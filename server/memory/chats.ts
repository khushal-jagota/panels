import type { CHAT_EXPORTS } from '../drivers/built_in.ts';
import { setImmediate } from 'node:timers/promises';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { clean_record, clean_text, REMOVED } from './secrets.ts';
import { with_media_file } from './brain/media.ts';
import type { GBrain } from './brain/gbrain.ts';

export type ChatFormat = (typeof CHAT_EXPORTS)[keyof typeof CHAT_EXPORTS]['format'];
export interface ChatSelection {
  format: ChatFormat;
  chats: Record<string, unknown>[];
  save?: boolean;
}

interface Session {
  sessionId: string;
  statuses: string[];
  error?: string;
  skipped?: string;
  pending?: string[];
  redactions?: number;
}
interface Receipt {
  source_id: string;
  files: { path: string; error?: string; sessions: Session[] }[];
  pages: { imported: number; skipped: number; planned: number; pending: number; errored: number };
  slugsTouched: string[];
}
class UnreadableChats extends PlannerError {
  constructor() {
    super('validation', 'These chats could not be read. Check the export and try again.');
  }
}

export async function ingest_chats(
  brain: Pick<GBrain, 'run'>,
  temporary: string,
  format: ChatFormat,
  chats: unknown[],
  preview: boolean,
) {
  return with_media_file(
    temporary,
    'conversations.json',
    Buffer.from(JSON.stringify(chats)),
    async (path) => {
      const { code, out } = await brain.run([
        'transcripts',
        'ingest',
        path,
        '--format',
        format,
        '--source-id',
        'default',
        '--json',
        ...(preview ? ['--dry-run'] : []),
      ]);
      const failed = () => new UnreadableChats();
      let receipt: Receipt;
      try {
        receipt = JSON.parse(out);
      } catch {
        throw failed();
      }
      const file = receipt.files?.[0];
      if (
        receipt.source_id !== 'default' ||
        receipt.files?.length !== 1 ||
        file?.path !== path ||
        file.error ||
        !receipt.pages
      )
        throw failed();
      if (code !== 0 && !receipt.pages.pending && !receipt.pages.errored) throw failed();
      return receipt;
    },
  );
}

const good = ({ error, skipped, pending, statuses }: Session) =>
  !error &&
  !skipped &&
  !pending &&
  statuses.length > 0 &&
  statuses.every((status) => ['planned', 'imported', 'skipped'].includes(status));

/** GBrain keeps the order and leaves out a chat without messages. */
function sessions_of(chats: Record<string, unknown>[], sessions: Session[]) {
  if (sessions.length === chats.length) return sessions;
  const ids = chats.map(({ conversation_id, id, uuid }) =>
    [conversation_id, id, uuid].find((one) => typeof one === 'string' && one),
  );
  let next = 0;
  return ids.map((id) => {
    const session = sessions[next];
    if (!session || (id ? id !== session.sessionId : ids.includes(session.sessionId))) return null;
    next++;
    return session;
  });
}

/** Cleans JSON as plain text. `clean_text` takes the quotes of a value away, so they come back. */
function clean_json(held: unknown): unknown {
  const text = JSON.stringify(held);
  const clean = clean_text(text);
  if (clean === text) return held;
  const quoted = clean.replace(/"(?:[^"\\]|\\.)*"|\[secret removed\]/g, (one) =>
    one === REMOVED ? JSON.stringify(one) : one,
  );
  try {
    return JSON.parse(quoted);
  } catch {
    return undefined;
  }
}
/** A key such as `wifi pw` marks its value as a secret, also in a list. */
function clean_pairs(held: unknown, key = ''): unknown {
  if (Array.isArray(held)) return held.map((item) => clean_pairs(item, key));
  if (is_record(held))
    return Object.fromEntries(
      Object.entries(held).map(([name, value]) => [clean_text(name), clean_pairs(value, name)]),
    );
  const pair = clean_json({ [key]: held });
  return is_record(pair) ? Object.values(pair)[0] : REMOVED;
}
/** ChatGPT keeps a canvas document as JSON in a string, where `\n` and `\"` hide a password. */
function clean_words(text: string): string {
  if (!/^\s*[[{]/.test(text)) return clean_text(text);
  let held: unknown;
  try {
    held = JSON.parse(text);
  } catch {
    return clean_text(text);
  }
  const pairs = clean_pairs(clean_record(held, clean_words));
  // Some keys of a provider show only beside the words around them.
  const after = JSON.stringify(clean_json(pairs) ?? pairs);
  // The reading of JSON drops the first of two equal keys, but the text still has it.
  return after === JSON.stringify(held) && clean_text(text) === text ? text : after;
}
/** GBrain joins the parts of a canvas document before it reads the JSON. */
function join_canvas(chat: Record<string, unknown>) {
  if (!is_record(chat.mapping)) return chat;
  const mapping = Object.entries(chat.mapping).map(([id, node]) => {
    const message = is_record(node) && is_record(node.message) ? node.message : null;
    const content = message && is_record(message.content) ? message.content : null;
    if (!content || !/^canmore\./.test(String(message!.recipient))) return [id, node];
    const { parts } = content;
    if (!Array.isArray(parts) || !parts.every((part) => typeof part === 'string'))
      return [id, node];
    const joined = { ...message, content: { ...content, parts: [parts.join('')] } };
    return [id, { ...(node as object), message: joined }];
  });
  return { ...chat, mapping: Object.fromEntries(mapping) };
}

/** One part of an export. The page sends the next part after the answer. */
export async function selected_chats(
  { format, chats, save = false }: ChatSelection,
  ingest: (chats: unknown[], preview: boolean) => Promise<Receipt>,
  read: (slug: string) => Promise<boolean>,
) {
  if (
    !chats.length ||
    !chats.every(
      (chat) =>
        is_record(chat) &&
        (format === 'chatgpt' ? is_record(chat.mapping) : Array.isArray(chat.chat_messages)),
    )
  )
    throw new PlannerError('validation', 'Choose conversations from one supported export.');
  const cleaned: Record<string, unknown>[] = [];
  const secrets = new Set<number>();
  for (const [index, given] of chats.entries()) {
    const chat = join_canvas(given);
    const clean = clean_record(chat, clean_words);
    if (JSON.stringify(clean) !== JSON.stringify(chat)) secrets.add(index);
    cleaned.push(clean);
    // A long text takes time to clean, and the server must answer others too.
    await setImmediate();
  }
  const unreadable: number[] = [];
  let ended = 0;
  let pages = 0;
  let unchanged = 0;
  const send = async (from: number, to: number): Promise<void> => {
    const part = cleaned.slice(from, to);
    let receipt: Receipt;
    try {
      receipt = await ingest(part, !save);
    } catch (error) {
      if (!(error instanceof UnreadableChats)) throw error;
      if (part.length === 1) {
        ended++;
        return void unreadable.push(from);
      }
      // One damaged chat can end the whole run of GBrain.
      const middle = from + Math.ceil(part.length / 2);
      await send(from, middle);
      return send(middle, to);
    }
    pages += save ? receipt.pages.imported : receipt.pages.planned;
    for (const [at, session] of sessions_of(part, receipt.files[0]!.sessions).entries()) {
      if (!session || !good(session)) unreadable.push(from + at);
      else {
        if (session.redactions) secrets.add(from + at);
        if (session.statuses.every((status) => status === 'skipped')) unchanged++;
      }
    }
    const first = receipt.slugsTouched[0];
    if (save && first && !(await read(first)))
      throw new PlannerError('validation', 'The saved chats could not be read. Try again.');
  };
  await send(0, cleaned.length);
  // Then GBrain itself does not work, and the page must stop and keep the rest.
  if (ended > 1 && ended === chats.length)
    throw new PlannerError('validation', 'The memory did not take these chats. Try again.');
  return { pages, unchanged, secrets: secrets.size, unreadable };
}
