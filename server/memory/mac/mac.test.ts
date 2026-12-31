import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { MachineRelay } from '../../executor/relay.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';
import { MemoryFolder } from '../folder.ts';
import { MacSources } from './home.ts';
import { MacHelper } from './machine.ts';
import { runs } from '../brain/processes.ts';

// Only a Mac has codesign. The app of a second channel is the one that the first channel installed.
vi.mock(import('../command.ts'), async (original) => {
  const { run_command, ...rest } = await original();
  return {
    ...rest,
    run_command: async (children, argv, ...options) =>
      argv[0] === '/usr/bin/codesign'
        ? { code: 0, out: '', err: 'TeamIdentifier=T\nCDHash=C' }
        : run_command(children, argv, ...options),
  };
});

const MAC = 'mac';
/** Stands in for the app of GBrain. It answers each request, also one that changes something. */
const HELPER = `
const { readFileSync, appendFileSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const folder = process.env.HOME + '/Library/Application Support/GBrain Helper/';
if (process.argv[2] === 'register') {
  spawn(process.execPath, [__filename, 'serve'], { detached: true, stdio: 'ignore' }).unref();
  process.exit();
}
writeFileSync(folder + 'pid', String(process.pid));
require('node:http').createServer((request, response) => {
  if (request.url !== '/health') appendFileSync(folder + 'asked', request.url + '\\n');
  const data = JSON.parse(readFileSync(folder + 'states.json', 'utf8'));
  const wait = request.url === '/v1/imessage/thread?slow' ? 500 : 0;
  setTimeout(() => response.end(JSON.stringify({ data })), wait);
}).listen(JSON.parse(readFileSync(folder + 'config.json', 'utf8')).port, '127.0.0.1');
`;
const stops: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** Both ends with a real connection between them. */
async function connect_mac(state: string) {
  const root = mkdtempSync(join(tmpdir(), 'memory-mac-'));
  stops.push(() => rmSync(root, { recursive: true, force: true }));
  const program = join(root, 'package/GBrain Helper.app/Contents/MacOS/gbrain-apple-helper');
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(`${program}.cjs`, HELPER);
  writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' "$0.cjs" "$@"\n`);
  chmodSync(program, 0o755);
  const helper_folder = join(root, 'person/Library/Application Support/GBrain Helper');
  mkdirSync(helper_folder, { recursive: true });
  writeFileSync(join(helper_folder, 'states.json'), JSON.stringify([{ id: 'imessage', state }]));

  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const children = new OneShotChildren();
  const helper = new MacHelper({
    packaged_app: join(root, 'package/GBrain Helper.app'),
    home: join(root, 'person'),
    children,
    open_channel: async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      await once(socket, 'open');
      return socket;
    },
  });
  let is_away = false;
  let cut_before_answer = false;
  const folder = new MemoryFolder(join(root, 'planner.db'));
  folder.write_mac_sources({ imessage: { machine_id: MAC, on: true } });
  const home = new MacSources({
    folder,
    macs: () => [{ machine_id: MAC, name: 'Mac', is_away }],
    ask: async (_machine, request, opens_channel) => {
      if (is_away) return null;
      const opened = once(server, 'connection') as Promise<[WebSocket]>;
      const { error } = await helper.answer({ ...request, channel: opens_channel ? 'a' : null });
      const relay = error || !opens_channel ? null : new MachineRelay((await opened)[0]);
      if (relay && cut_before_answer) {
        cut_before_answer = false;
        relay.socket.terminate();
        await once(relay.socket, 'close');
      }
      return { error: error ?? null, relay };
    },
  });
  stops.push(async () => {
    home.close();
    await helper.stop();
    server.close();
    const pid = join(helper_folder, 'pid');
    if (!existsSync(pid)) return;
    // The number can belong to another program by now.
    const number = Number(readFileSync(pid, 'utf8'));
    if (await runs(number, root)) process.kill(number);
  });
  return {
    home,
    folder,
    asked: () => readFileSync(join(helper_folder, 'asked'), 'utf8').trim().split('\n'),
    cut_next_channel_before_answer() {
      cut_before_answer = true;
      for (const socket of server.clients) socket.terminate();
    },
    go_away() {
      is_away = true;
      for (const socket of server.clients) socket.terminate();
    },
  };
}

// Risk: the helper trusts each request from its own Mac, so the home could send a message there.
// Risk: the first read of the messages takes long, and connecting the contacts meanwhile ends it.
// Risk: the helper does not find a chat with a space in its id, so its messages are never read.
test('only reads reach the helper, and a change for one source does not end a read of the other', async () => {
  const { home, folder, asked } = await connect_mac('ok');
  const { port } = await home.address('imessage');
  const ask = (method: string, path: string) =>
    new Promise<number>((resolve, reject) => {
      http
        .request({ host: '127.0.0.1', port, method, path }, (response) => {
          response.resume();
          resolve(response.statusCode!);
        })
        .once('error', reject)
        .end();
    });
  const reads = [
    '/v1/sources',
    '/v1/imessage/threads?limit=2',
    '/v1/imessage/thread',
    '/v1/contacts/changes',
  ];
  for (const path of reads) expect(await ask('GET', path)).toBe(200);
  for (const [method, path] of [
    ['GET', '/health'],
    ['GET', '//'],
    ['POST', '/v1/admin/send'],
    ['GET', '/v1/admin/contacts'],
    ['POST', '/v1/imessage/send'],
    ['POST', '/v1/contacts/batch'],
    ['POST', '/v1/imessage/threads'],
    ['GET', '/v1/imessage/attachment'],
    ['GET', '/v1/imessage/../admin/send'],
  ] as const)
    expect(await ask(method, path)).toBe(403);
  expect(asked()).toEqual(reads);
  // GBrain writes a space as "+" and a plus as "%2B". The helper reads "+" as a plus.
  const with_id = (id: string) => `/v1/imessage/thread?thread_id=${id}&limit=500`;
  expect(await ask('GET', with_id('Garden+Shop'))).toBe(200);
  expect(await ask('GET', with_id('%2B15550100001'))).toBe(200);
  expect(asked().slice(-2)).toEqual([with_id('Garden%20Shop'), with_id('%2B15550100001')]);
  expect(await home.state('imessage')).toEqual({ kind: 'ready' });
  const before = asked().length;

  const read = ask('GET', '/v1/imessage/thread?slow');
  await vi.waitFor(() => expect(asked()).toHaveLength(before + 1));
  const on = { machine_id: MAC, on: true };
  folder.write_mac_sources({ imessage: on, contacts: on });
  await home.settle();
  expect(await read).toBe(200);
});

// Risk: GBrain often gives up early, and the connections that stay open make the Mac look away.
// Risk: the page asks the person to change macOS while the Mac only sleeps, or the reverse.
// Risk: a channel that is cut before the Mac answers makes the Mac look away until a restart.
test('a Mac without access looks away only when it is away, also after connections that GBrain gave up', async () => {
  const { home, cut_next_channel_before_answer, go_away } = await connect_mac('no_access');
  const { port } = await home.address('imessage');
  // The helper still starts, so GBrain gives up before the Mac answers. One channel takes 18.
  for (let count = 0; count < 17; count++) {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.resetAndDestroy();
  }
  expect(await home.state('imessage')).toEqual({ kind: 'no_access' });
  const states = [home.state('imessage'), home.state('imessage')];
  expect(await Promise.all(states)).toEqual([{ kind: 'no_access' }, { kind: 'no_access' }]);
  cut_next_channel_before_answer();
  await vi.waitFor(async () => expect(await home.state('imessage')).toEqual({ kind: 'no_access' }));
  go_away();
  expect(await home.state('imessage')).toEqual({ kind: 'away' });
});
