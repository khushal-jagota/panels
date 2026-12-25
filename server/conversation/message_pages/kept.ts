import { canonical_principal } from '../../agent_identity/data.ts';
import { pack_page } from '../../cli/pack_page.ts';
import type { Principal } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { read_file_for_agent } from '../../files/agent_file.ts';
import { file_address } from '../../files/cli/links.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';
import { home_machine_id } from '../../machines/home.ts';
import { page_file_id, type MessagePageKey } from '../../shared/message_pages.ts';
import type { ConversationMessageFiles } from '../message_files.ts';
import type { StoredConversationEvent } from '../record/contracts.ts';
import { pages_of_event, read_message_page } from './data.ts';

/**
 * The files of an agent on another machine follow its message by some seconds. The home can also
 * hold an older version of the file for that time, so the second try copies it again.
 */
const FROM_ANOTHER_MACHINE_MS = [4_000, 30_000];
/** When a file or a picture of the page is not there yet. */
const MISSING_AGAIN_MS = [5_000, 60_000, 600_000];

/** The address of HTML that stands in the text itself. Its pictures count from the agent's folder. */
function written_address(agent: Principal): string {
  const folder =
    agent.kind === 'ticket'
      ? `tickets/${agent.id}`
      : agent.kind === 'manager'
        ? `managers/${agent.id}`
        : 'chief';
  return `/files/${folder}/message.html`;
}

/** Keeps a copy of each page in a message, with its pictures, as a proposal does. */
export class KeptMessagePages {
  readonly #database: Database;
  readonly #db_path: string;
  readonly #files: ConversationMessageFiles;
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly #work = new Map<string, Promise<boolean>>();
  #closed = false;

  constructor(database: Database, db_path: string, files: ConversationMessageFiles) {
    this.#database = database;
    this.#db_path = db_path;
    this.#files = files;
  }

  /** Call this when the event is saved. */
  keep_new(event: Pick<StoredConversationEvent, 'conversation_id' | 'sequence' | 'payload'>): void {
    const { conversation_id, sequence } = event;
    const pages = pages_of_event(event.payload);
    if (!pages.length || this.#closed) return;
    const at_home = this.#database.read(
      (sql) => conversation_machine_id(sql, conversation_id) === home_machine_id(sql),
    );
    const tries = at_home ? [0] : FROM_ANOTHER_MACHINE_MS;
    for (const place of pages.keys()) {
      const page = { sequence, place };
      for (const [index, wait] of tries.entries())
        this.#later(wait, async () => {
          if (index === tries.length - 1) await this.#keep_until_whole(conversation_id, page, 0);
          else await this.keep(conversation_id, page);
        });
    }
  }

  /** True when the copy has everything that the page names. */
  keep(conversation_id: string, page: MessagePageKey): Promise<boolean> {
    const key = `${conversation_id}/${page_file_id(page)}`;
    const running = this.#work.get(key);
    if (running) return running;
    const work = this.#copy(conversation_id, page).finally(() => this.#work.delete(key));
    this.#work.set(key, work);
    return work;
  }

  /** A reader can come before the copy, or after a restart that ended the tries. */
  async keep_if_missing(conversation_id: string, page: MessagePageKey): Promise<void> {
    try {
      this.#files.path_of(conversation_id, page_file_id(page));
    } catch {
      await this.keep(conversation_id, page);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    await Promise.allSettled(this.#work.values());
  }

  async #keep_until_whole(conversation_id: string, page: MessagePageKey, tried: number) {
    if (await this.keep(conversation_id, page)) return;
    const wait = MISSING_AGAIN_MS[tried];
    if (wait !== undefined)
      this.#later(wait, () => this.#keep_until_whole(conversation_id, page, tried + 1));
  }

  #later(wait: number, run: () => Promise<void>): void {
    if (this.#closed) return;
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      run().catch((error: unknown) => console.warn('Cannot keep the page of a message', error));
    }, wait);
    timer.unref();
    this.#timers.add(timer);
  }

  async #copy(conversation_id: string, key: MessagePageKey): Promise<boolean> {
    const found = this.#database.read((sql) => {
      const page = read_message_page(sql, conversation_id, key);
      const agent = page && canonical_principal(sql, conversation_id);
      return page && agent && { page, agent };
    });
    if (!found) return true;
    const { page, agent } = found;
    const read = (address: string) =>
      read_file_for_agent(this.#database, this.#db_path, agent, address);
    const address = 'html' in page ? written_address(agent) : file_address(page.address);
    const html = 'html' in page ? page.html : address && (await read(address))?.toString('utf8');
    if (!address || !html) return false;
    const missing = new Set<string>();
    const packed = await pack_page(read, address, html, missing);
    await this.#files.keep(conversation_id, Buffer.from(packed), {
      media_type: 'text/html',
      stored_file_id: page_file_id(key),
    });
    return missing.size === 0;
  }
}
