import { canonical_principal } from '../../agent_identity/data.ts';
import { pack_page } from '../../cli/pack_page.ts';
import type { Principal } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { dirname, join } from 'node:path';
import type { PageFile } from '../../files/page_pictures.ts';
import { copy_film } from '../../files/film_copies.ts';
import { file_for_agent, read_file_for_agent } from '../../files/agent_file.ts';
import { file_address } from '../../files/cli/links.ts';
import { file_type } from '../../files/mime.ts';
import { agent_of, keep_writers, named_writers } from '../../files/page_writers.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';
import { home_machine_id } from '../../machines/home.ts';
import { page_file_id, type MessagePageKey } from '../../shared/message_pages.ts';
import type { ConversationMessageFiles } from '../message_files.ts';
import type { StoredConversationEvent } from '../record/contracts.ts';
import { copy_id_of, pages_of_event, read_message_page } from './data.ts';

/**
 * The files of an agent on another machine follow its message by some seconds. The home can also
 * hold an older version of the file for that time, so the second try copies it again.
 */
const FROM_ANOTHER_MACHINE_MS = [4_000, 30_000];
/** When a file or a picture of the page is not there yet. */
const MISSING_AGAIN_MS = [5_000, 60_000, 600_000];
const MOST_BYTES = 64 * 1024 * 1024;
/** What a page shows or runs. A page can send what it holds, so it gets no other file. */
const PART_OF_A_PAGE = /^(?:image|font|audio|video)\/|^text\/(?:css|html|javascript|vtt)\b/;

/** One copy: the HTML and the files that it has, and how many files it does not have. */
interface Copy {
  readonly html: string;
  /** The files in the copy, for a later try. Empty when no file can still come. */
  readonly files: ReadonlyMap<string, Buffer>;
  readonly films?: ReadonlyMap<string, PageFile>;
  /** Files that can still come. */
  readonly missing: number;
  /** Files that do not fit. A new try cannot change that. */
  readonly too_large: number;
}

/** A page while its copy can still change. */
interface Tries {
  /** Another machine wrote the page and the first try is not made, so the home can hold an old file. */
  waiting: boolean;
  copy: Copy | null;
  /** A reader got the copy, so a later try only adds the files that it does not have. */
  shown: boolean;
}
const NOTHING_TO_WAIT_FOR: Copy = { html: '', files: new Map(), missing: 0, too_large: 0 };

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
  readonly #work = new Map<string, Promise<Copy | null>>();
  readonly #tries = new Map<string, Tries>();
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
      const key = copy_id_of(conversation_id, page);
      const state: Tries = { waiting: !at_home, copy: null, shown: false };
      this.#tries.set(key, state);
      for (const [index, wait] of tries.entries())
        this.#later(wait, async () => {
          state.waiting = false;
          if (index === tries.length - 1) await this.#keep_until_whole(conversation_id, page);
          else await this.#keep(conversation_id, page);
        });
    }
  }

  /** Null when the page is not there yet. `before` is an earlier copy without all of its files. */
  #keep(conversation_id: string, page: MessagePageKey, before: Copy | null = null) {
    const key = copy_id_of(conversation_id, page);
    const running = this.#work.get(key);
    if (running) return running;
    const tries = this.#tries.get(key);
    const work = this.#copy(conversation_id, page, before ?? (tries?.shown ? tries.copy : null))
      .then((copy) => {
        if (tries && copy) tries.copy = copy;
        return copy;
      })
      .finally(() => this.#work.delete(key));
    this.#work.set(key, work);
    return work;
  }

  /** A reader can come before the copy, or after a restart that ended the tries. */
  async keep_if_missing(conversation_id: string, page: MessagePageKey): Promise<void> {
    const key = copy_id_of(conversation_id, page);
    // A copy that is being made can replace the one that this reader would get.
    await this.#work.get(key)?.catch(() => null);
    const tries = this.#tries.get(key);
    try {
      this.#files.path_of(conversation_id, page_file_id(page));
    } catch {
      if (!tries?.waiting) await this.#keep(conversation_id, page);
    }
    if (tries?.copy?.html) tries.shown = true;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    await Promise.allSettled(this.#work.values());
  }

  async #keep_until_whole(
    conversation_id: string,
    page: MessagePageKey,
    tried = 0,
    before: Copy | null = null,
  ) {
    const copy = await this.#keep(conversation_id, page, before);
    const wait = MISSING_AGAIN_MS[tried];
    if (copy?.missing === 0 || wait === undefined)
      this.#tries.delete(copy_id_of(conversation_id, page));
    else this.#later(wait, () => this.#keep_until_whole(conversation_id, page, tried + 1, copy));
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

  async #copy(
    conversation_id: string,
    key: MessagePageKey,
    before: Copy | null,
  ): Promise<Copy | null> {
    const found = this.#database.read((sql) => {
      const page = read_message_page(sql, conversation_id, key);
      const agent = page && canonical_principal(sql, conversation_id);
      return page && agent && { page, agent };
    });
    if (!found) return NOTHING_TO_WAIT_FOR;
    if (before?.missing === 0) return before;
    const { page, agent } = found;
    const read = (address: string, most_bytes = MOST_BYTES) =>
      read_file_for_agent(this.#database, this.#db_path, agent, address, most_bytes);
    const files = new Map(before?.files);
    const read_part = async (address: string, most_bytes: number) => {
      if (!PART_OF_A_PAGE.test(file_type(address).mime)) return null;
      const contents =
        files.get(address) ?? (await read(address, Math.min(most_bytes, MOST_BYTES)));
      if (contents && contents !== 'too_large') files.set(address, contents);
      return contents;
    };
    const address = 'html' in page ? written_address(agent) : file_address(page.address);
    // The file can change while a picture is missing, and the copy stays as it was sent.
    const source = before?.html ?? ('html' in page ? page.html : address && (await read(address)));
    if (source === 'too_large') return NOTHING_TO_WAIT_FOR;
    const html = source?.toString('utf8');
    if (!address || !html) return null;
    const missing = new Set<string>();
    const too_large = new Set<string>();
    const films = new Map(before?.films);
    const folder = join(
      dirname(this.#db_path),
      'files',
      'conversations',
      conversation_id,
      page_file_id(key) + '.films',
    );
    let room = MOST_BYTES;
    const packed = await pack_page(
      read_part,
      address,
      html,
      missing,
      {
        most: MOST_BYTES,
        too_large,
      },
      async (needed, available) => {
        let film = films.get(needed);
        if (!film) {
          const source = file_for_agent(this.#database, this.#db_path, agent, needed);
          if (!source || !('file' in source)) return null;
          const copy = await copy_film(
            folder,
            source.file,
            needed,
            Math.min(room, available),
          ).catch(() => null);
          if (!copy || copy === 'too_large') return copy;
          films.set(needed, (film = copy));
        }
        room -= Math.ceil(film.size / 3) * 4;
        return film;
      },
    );
    const copy: Copy = {
      html,
      films,
      files: missing.size ? files : new Map(),
      missing: missing.size,
      too_large: too_large.size,
    };
    // The earlier copy stays, but only a file that can still come is worth a new try.
    if (before && copy.missing + copy.too_large >= before.missing + before.too_large)
      return { ...before, missing: copy.missing, too_large: copy.too_large };
    // Another agent can have written the file, and it can change after this copy.
    if ('address' in page)
      this.#database.write((tx) => {
        for (const holder of agent_of(agent))
          if (holder)
            keep_writers(
              tx,
              holder,
              copy_id_of(conversation_id, key),
              packed.length,
              named_writers(tx, this.#db_path, holder, page.address),
            );
      });
    await this.#files.keep(conversation_id, Buffer.from(packed), {
      media_type: 'text/html',
      stored_file_id: page_file_id(key),
    });
    return copy;
  }
}
