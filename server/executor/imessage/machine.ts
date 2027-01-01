import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type WebSocket from 'ws';
import { applicationRootFromEnvironment } from '../../core/config.ts';
import { MachineRelay } from '../relay.ts';
import { INSTALLED_NAMES } from '../../installation/names.ts';
import { MAC_RUNTIME_LAUNCHER_APP } from '../../installation/service_definition.ts';
import { refused_folders } from '../machine/protected_folders.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import {
  EXPIRED,
  read_packet,
  write_packet,
  type Answer,
  type Packet,
  type Request,
} from './channel.ts';

export const HELPER = 'Regular Staff Messages Helper.app';
const FOLDER_SETTINGS =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';
const unavailable = 'Check Regular Staff Messages Helper on the Mac.';

export function messages_app() {
  const app = join(
    applicationRootFromEnvironment(),
    MAC_RUNTIME_LAUNCHER_APP,
    'Contents/Helpers',
    HELPER,
  );
  return process.platform === 'darwin' && existsSync(app) ? app : null;
}

// Launch Services gives the signed helper its own Mac permissions. Only a socket name
// goes on the command line. The one request and answer live in memory.
export async function call_helper(
  app: string,
  children: OwnedOneShotChildren,
  request: Request,
  bytes: Buffer,
): Promise<Packet> {
  const folder = await mkdtemp(join(tmpdir(), 'rs-'));
  const path = join(folder, 'm');
  const server = createServer({ allowHalfOpen: true });
  const reply = Promise.withResolvers<Packet>();
  let peer: Socket | undefined;
  const fail = () => reply.reject(Error(unavailable));
  const timer = setTimeout(fail, 55000);
  try {
    children.signal.throwIfAborted();
    children.signal.addEventListener('abort', fail, { once: true });
    server.on('error', fail);
    server.once('connection', (socket) => {
      peer = socket;
      server.close();
      socket.on('error', fail);
      write_packet(socket, request, bytes);
      read_packet<Answer>(socket).then(reply.resolve, fail);
    });
    server.listen(path, () => {
      try {
        const child = children.spawn('/usr/bin/open', ['-n', '-g', '-j', app, '--args', path], {
          stdio: 'ignore',
        });
        child.once('error', fail);
        child.once('close', (code) => {
          if (code !== 0) fail();
        });
      } catch {
        fail();
      }
    });
    return await reply.promise;
  } finally {
    clearTimeout(timer);
    children.signal.removeEventListener('abort', fail);
    peer?.destroy();
    if (server.listening) server.close();
    await rm(folder, { force: true, recursive: true });
  }
}

/** The folder that the helper had under its earlier identifier counts until the helper takes it away. */
async function has_receipts(): Promise<boolean> {
  const { newest, earlier } = INSTALLED_NAMES.mac_messages_helper_identifier;
  const support = join(homedir(), 'Library/Application Support');
  const folder = async (name: string) => {
    const found = await lstat(join(support, name)).catch(() => null);
    return found?.isDirectory() ?? false;
  };
  for (const name of earlier) if (await folder(name)) return true;
  if (!(await folder(newest))) return false;
  for (const id of await readdir(join(support, newest))) {
    if (!/^[0-9A-F-]{36}$/.test(id)) continue;
    const receipt = await lstat(join(support, newest, id));
    if (receipt.isFile() && receipt.nlink === 1 && receipt.uid === process.getuid?.()) return true;
  }
  return false;
}

// Only the signed helper can inspect Attachments. Its receipts survive a restart.
export async function clean_message_files(app: string, children: OwnedOneShotChildren) {
  const { signal } = children;
  while (!signal.aborted) {
    try {
      if (await has_receipts())
        await call_helper(app, children, { action: 'cleanup' }, Buffer.alloc(0));
    } catch {
      // The helper cannot check them now.
    }
    await sleep(3600000, undefined, { signal, ref: false }).catch(() => {});
  }
}

export async function answer_messages(
  stream: Duplex,
  run: (request: Request, bytes: Buffer) => Promise<Packet>,
) {
  let send = false;
  try {
    const { body, bytes } = await read_packet<Request>(stream, true);
    send = body.action === 'send';
    if (send && !(Date.now() < (body.expires ?? 0)))
      return write_packet(stream, { error: EXPIRED });
    const result = await run(body, bytes);
    write_packet(stream, result.body, result.bytes);
  } catch {
    write_packet(stream, send ? { outcome: 'unknown' } : { error: unavailable });
  }
}

/** The folders belong to the program that runs the agents, and not to the helper. */
async function answer_folders(
  action: string,
  updates: string,
  children: OwnedOneShotChildren,
): Promise<Packet> {
  if (action === 'open_folders')
    children.spawn('/usr/bin/open', [FOLDER_SETTINGS], { stdio: 'ignore' });
  return { body: { folders: await refused_folders(updates) } };
}

export function serve_messages(
  socket: WebSocket,
  app: string,
  children: OwnedOneShotChildren,
  updates: string,
) {
  const relay = new MachineRelay(socket, async (stream) => {
    void answer_messages(stream, (request, bytes) =>
      ['folders', 'open_folders'].includes(request.action)
        ? answer_folders(request.action, updates, children)
        : call_helper(app, children, request, bytes),
    );
  });
  const close = () => relay.close();
  children.signal.addEventListener('abort', close, { once: true });
  socket.once('close', () => children.signal.removeEventListener('abort', close));
  if (children.signal.aborted) close();
}
