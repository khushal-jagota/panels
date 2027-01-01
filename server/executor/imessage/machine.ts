import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type WebSocket from 'ws';
import { applicationRootFromEnvironment } from '../../core/config.ts';
import { MACHINE_WORKER_APP_ENV } from '../machine/configuration.ts';
import { mac_installation_paths } from '../machine/platform.ts';
import { refused_folders } from '../machine/protected_folders.ts';
import { MachineRelay } from '../relay.ts';
import { INSTALLED_NAMES } from '../../installation/names.ts';
import { signed_by_our_team } from '../../installation/mac_signature.ts';
import { MAC_RUNTIME_MESSAGES_HELPER } from '../../installation/service_definition.ts';
import { run_command } from '../../memory/command.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import {
  EXPIRED,
  INSTALL_HELPER,
  REFUSED_FOLDERS,
  SHOW_FOLDERS,
  SHOW_FULL_DISK_ACCESS,
  read_packet,
  write_packet,
  type Answer,
  type Packet,
  type Request,
} from './channel.ts';

const unavailable = 'Check Regular Staff Messages Helper on the Mac.';

const helper_place = () => join(applicationRootFromEnvironment(), MAC_RUNTIME_MESSAGES_HELPER);
export function messages_app() {
  const app = helper_place();
  return process.platform === 'darwin' && existsSync(app) ? app : null;
}

const SYSTEM = { PATH: '/usr/bin:/bin' };
/** Puts the helper from the release of the home into its place. The next update brings its own one. */
async function install_helper(archive: Buffer, children: OwnedOneShotChildren): Promise<Packet> {
  const place = helper_place();
  if (existsSync(place)) return { body: {} };
  await mkdir(dirname(place), { recursive: true });
  const work = await mkdtemp(join(dirname(place), '.messages-helper-'));
  const run = (...argv: string[]) =>
    run_command(children, argv, SYSTEM, { limit_seconds: 15, signal: children.signal });
  try {
    const file = join(work, 'helper.tar.gz');
    await writeFile(file, archive);
    const helper = join(work, basename(place));
    const rule = signed_by_our_team(INSTALLED_NAMES.mac_messages_helper_identifier.newest);
    const unpacked = await run('/usr/bin/tar', '-xzf', file, '-C', work);
    if (
      unpacked.code !== 0 ||
      (await run('/usr/bin/codesign', '--verify', '--strict', '-R', rule, helper)).code !== 0
    )
      return {
        body: {
          error:
            'The signature of Regular Staff Messages Helper is not right, so it was not installed. Try again.',
        },
      };
    await rename(helper, place);
    return { body: {} };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The name of the other entry under Full Disk Access, while it is on. */
async function other_full_disk_access(children: OwnedOneShotChildren) {
  const started_by =
    process.env[MACHINE_WORKER_APP_ENV] ?? mac_installation_paths(homedir()).app_executable;
  const app = /([^/]+)\.app\/Contents\/MacOS\/[^/]+$/.exec(started_by)?.[1];
  if (!app) return undefined;
  const look = fileURLToPath(new URL('./full_disk_access.ts', import.meta.url));
  const { code } = await run_command(children, [process.execPath, look], SYSTEM, {
    limit_seconds: 5,
    signal: children.signal,
  });
  return code === 0 ? app : undefined;
}

/** Opens a page of System Settings on the Mac. */
const open_settings = (page: string, children: OwnedOneShotChildren) =>
  run_command(
    children,
    ['/usr/bin/open', `x-apple.systempreferences:com.apple.preference.security?${page}`],
    SYSTEM,
    { limit_seconds: 10 },
  );

const SETUP = new Set(['status', 'disk', 'contacts', 'automation']);
/** Answers one request of the home. */
export async function answer_home(
  request: Request,
  bytes: Buffer,
  children: OwnedOneShotChildren,
  updates: string,
): Promise<Packet> {
  if (request.action === SHOW_FOLDERS) await open_settings('Privacy_FilesAndFolders', children);
  if ([REFUSED_FOLDERS, SHOW_FOLDERS].includes(request.action))
    return { body: { folders: await refused_folders(updates) } };
  if (request.action === INSTALL_HELPER) return install_helper(bytes, children);
  const app = messages_app();
  if (!app) return { body: { error: unavailable } };
  if (request.action === SHOW_FULL_DISK_ACCESS) {
    await open_settings('Privacy_AllFiles', children);
    request = { action: 'status' };
  }
  if (!SETUP.has(request.action)) return call_helper(app, children, request, bytes);
  const [packet, other] = await Promise.all([
    call_helper(app, children, request, bytes),
    other_full_disk_access(children).catch(() => undefined),
  ]);
  return {
    ...packet,
    body: { ...packet.body, ...(other && { turn_off_full_disk_access: other }) },
  };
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
export async function clean_message_files(children: OwnedOneShotChildren) {
  const { signal } = children;
  while (!signal.aborted) {
    try {
      const app = messages_app();
      if (app && (await has_receipts()))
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

export function serve_messages(
  socket: WebSocket,
  children: OwnedOneShotChildren,
  run: (request: Request, bytes: Buffer) => Promise<Packet>,
) {
  const relay = new MachineRelay(socket, async (stream) => {
    void answer_messages(stream, run);
  });
  const close = () => relay.close();
  children.signal.addEventListener('abort', close, { once: true });
  socket.once('close', () => children.signal.removeEventListener('abort', close));
  if (children.signal.aborted) close();
}
