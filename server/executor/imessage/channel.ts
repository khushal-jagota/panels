import type { Duplex } from 'node:stream';
import type { MachineRelay } from '../relay.ts';
import type { MacFolder } from '../../shared/connections.ts';
import { MAXIMUM_FILE_BYTES } from '../../connections/configuration.ts';

export const AWAY = 'The Mac is asleep or away. Wake it and try again.';
export const EXPIRED = 'The request expired on the Mac. Nothing was sent.';
export const SEND_MS = 5000;
/** GBrain waits 30 seconds for one read. */
const MEMORY_MS = 28000;
/** The home sends the helper to a Mac that has none. */
export const INSTALL_HELPER = 'install';
/** Opens the page of System Settings. The machine does this itself. */
export const SHOW_FULL_DISK_ACCESS = 'full_disk_access';
/** The machine itself answers these two. Neither needs the helper. */
export const REFUSED_FOLDERS = 'folders';
export const SHOW_FOLDERS = 'open_folders';
const INSTALL_MS = 20000;
export type Mac = {
  machine_id: string;
  name: string;
  is_away: boolean;
  /** The first question to this Mac brings the helper to it. */
  needs_helper?: boolean;
};
export type Request = {
  action: string;
  account?: string;
  chat?: string;
  /** What GBrain asks its helper, for `memory`. */
  path?: string;
  query?: string;
  offset?: number;
  message?: string;
  part?: number;
  to?: string;
  route?: string;
  text?: string;
  filename?: string;
  expires?: number;
};
export type Answer = {
  error?: string;
  access?: { automation: boolean; disk: boolean; contacts: boolean };
  helper?: string;
  /** The name of the other entry under Full Disk Access, while it is on. iMessage does not need it. */
  turn_off_full_disk_access?: string;
  /** The answer to `folders` and `open_folders`. */
  folders?: MacFolder[];
  account?: string;
  result?: Record<string, unknown>;
  file?: string;
  target?: { chat: string; name: string; to: string; route: string };
  outcome?: 'sent' | 'unknown';
};
export type Packet = { body: Answer; bytes?: Buffer };
export interface Macs {
  list(): Mac[];
  ask(id: string, request: Request, bytes?: Buffer): Promise<Packet>;
}

// The mailbox only opens a channel. Neither its journal nor its result contains chat data.
export function write_packet(stream: Duplex, body: Request | Answer, bytes?: Buffer) {
  stream.write(JSON.stringify(body) + '\n');
  stream.end(bytes);
}

export async function read_packet<T>(stream: Duplex, framed = false) {
  const chunks: Buffer[] = [];
  let length = 0;
  let size: number | undefined;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAXIMUM_FILE_BYTES + 8 * 1024 * 1024) throw Error('Message too large.');
    chunks.push(chunk);
    if (framed && length >= 4) {
      size ??= Buffer.concat(chunks, 4).readUInt32BE();
      if (length >= size + 4) break;
    }
  }
  if (framed && (size === undefined || size + 4 !== length)) throw Error('Incomplete packet.');
  const data = Buffer.concat(chunks).subarray(framed ? 4 : 0);
  const end = data.indexOf(10);
  if (end < 0 || end > 8 * 1024 * 1024) throw Error('Invalid Messages response.');
  return { body: JSON.parse(data.toString('utf8', 0, end)) as T, bytes: data.subarray(end + 1) };
}

export async function exchange(
  relay: MachineRelay,
  request: Request,
  bytes?: Buffer,
): Promise<Packet> {
  const sending = request.action === 'send';
  const setup = request.action === 'contacts' || request.action === 'automation';
  let dispatched = false;
  const timer = setTimeout(
    () => relay.close(),
    setup
      ? 55000
      : request.action === 'memory'
        ? MEMORY_MS
        : request.action === INSTALL_HELPER
          ? INSTALL_MS
          : SEND_MS,
  );
  try {
    const stream = await relay.connect();
    if (sending && !(Date.now() < (request.expires ?? 0))) return { body: { error: EXPIRED } };
    dispatched = true;
    // Keep the request side open until the reply arrives. Closing both sides of
    // a relay stream can otherwise discard the last frame before it is read.
    const header = Buffer.from(JSON.stringify(request) + '\n');
    const size = Buffer.alloc(4);
    size.writeUInt32BE(header.length + (bytes?.length ?? 0));
    stream.write(size);
    stream.write(header);
    if (bytes) stream.write(bytes);
    return await read_packet<Answer>(stream);
  } catch {
    return { body: sending && dispatched ? { outcome: 'unknown' } : { error: AWAY } };
  } finally {
    clearTimeout(timer);
    relay.close();
  }
}
