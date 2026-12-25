/** Both ends together: a real HTTP server, the box's program and one WebSocket between them. */
import { mkdtempSync, rmSync } from 'node:fs';
import http, { type IncomingMessage, type RequestListener } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair, Readable } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import WebSocket, { createWebSocketStream } from 'ws';
import { open_box_link } from './box.ts';
import {
  MAX_CONNECTIONS,
  MAX_WAITING_FRAMES,
  SILENT_SECONDS,
  WINDOW_BYTES,
} from './configuration.ts';
import { accept_machine_link } from './home.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function ends(serve: RequestListener) {
  const home = http.createServer(serve);
  home.listen(0, '127.0.0.1');
  const folder = mkdtempSync(join(tmpdir(), 'link-'));
  const socket_path = join(folder, 'home', 'link.sock');
  const box = await open_box_link({ host: '127.0.0.1', port: 0 }, socket_path);
  const sockets: WebSocket[] = [];
  // The machine code keeps its connections for the next request.
  const agent = new http.Agent({ keepAlive: true });
  cleanups.push(
    () => agent.destroy(),
    () => rmSync(folder, { recursive: true }),
    () => box.close(),
    () => home.close(),
    () => sockets.forEach((socket) => socket.terminate()),
  );
  const websocket = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${box.port}`, { perMessageDeflate: false });
    sockets.push(socket);
    const stream = createWebSocketStream(socket);
    stream.on('error', () => {});
    await new Promise((resolve) => socket.once('open', resolve));
    return { socket, stream };
  };
  const connect = async () => {
    const { socket, stream } = await websocket();
    return { socket, link: accept_machine_link(home, stream, 'machine') };
  };
  const ask = (path: string, body?: Readable) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const method = body === undefined ? 'GET' : 'POST';
      const request = http.request({ socketPath: socket_path, path, method, agent });
      request.once('response', resolve).on('error', reject);
      if (body === undefined) request.end();
      else body.pipe(request);
    });
  const text = async (path: string) => String(Buffer.concat(await (await ask(path)).toArray()));
  /** The machine code tries again after a refusal, so a test waits in the same way. */
  const answered = () => vi.waitFor(async () => expect(await text('/')).toBe('home'));
  return { home, connect, websocket, ask, text, answered };
}
const pieces = (count: number) =>
  Readable.from(
    (function* () {
      for (let index = 0; index < count; index++) yield Buffer.alloc(100_000, index % 251);
    })(),
  );
async function checked_bytes(stream: AsyncIterable<Buffer>): Promise<number> {
  let bytes = 0;
  for await (const chunk of stream) {
    for (let at = 0; at < chunk.length; at += 997)
      if (chunk[at] !== Math.floor((bytes + at) / 100_000) % 251)
        throw new Error(`wrong byte at ${bytes + at}`);
    bytes += chunk.length;
  }
  return bytes;
}

test('large bodies go both ways whole, also at the limit of connections, and a reader that stops holds up only itself', async () => {
  let written = 0;
  const waiting: http.ServerResponse[] = [];
  const { connect, ask, text, answered } = await ends(async (request, response) => {
    if (request.url === '/up') return void response.end(String(await checked_bytes(request)));
    if (request.url === '/wait') return void waiting.push(response);
    if (request.url !== '/down') return void response.end('home');
    const body = pieces(200);
    body.on('data', (chunk: Buffer) => (written += chunk.length));
    body.pipe(response);
  });
  await connect();
  await answered();
  const stopped = await ask('/down');
  await vi.waitFor(() => expect(written).toBeGreaterThan(WINDOW_BYTES));
  expect(await Promise.all(Array.from({ length: 40 }, () => text('/')))).toEqual(
    Array(40).fill('home'),
  );
  expect(written).toBeLessThan(4 * WINDOW_BYTES);
  const waits = Array.from({ length: MAX_CONNECTIONS - 1 }, () => text('/wait'));
  await vi.waitFor(() => expect(waiting).toHaveLength(MAX_CONNECTIONS - 1));
  for (const refused of await Promise.allSettled(Array.from({ length: 40 }, () => text('/'))))
    expect(refused).toMatchObject({ status: 'rejected', reason: { code: 'ECONNRESET' } });
  // The home serves the next link while the first one is full.
  await connect();
  await answered();
  for (const response of waiting) response.end('waited');
  expect(await Promise.all(waits)).toEqual(Array(MAX_CONNECTIONS - 1).fill('waited'));
  expect(await checked_bytes(stopped)).toBe(20_000_000);
  const uploaded = await ask('/up', pieces(200));
  expect(String(Buffer.concat(await uploaded.toArray()))).toBe('20000000');
});

test('a cut ends each open request at once, and the next link serves again', async () => {
  const { connect, ask, answered } = await ends((request, response) => {
    if (request.url === '/') response.end('home');
  });
  const { socket, link } = await connect();
  await answered();
  const waiting = expect(ask('/poll')).rejects.toMatchObject({ code: 'ECONNRESET' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  socket.terminate();
  await waiting;
  expect(await link.closed).toMatchObject({ on_purpose: false });
  await expect(ask('/')).rejects.toThrow();
  const next = await connect();
  await answered();
  next.link.close();
  expect(await next.link.closed).toMatchObject({ on_purpose: true });
});

test('a box that is silent, or that takes no answers, ends its link at the home', async () => {
  const { home, websocket } = await ends(() => {});
  const [near, far] = duplexPair({ highWaterMark: 1 });
  const full = accept_machine_link(home, near, 'machine');
  const frame = (type: number, id: number, body = '') => {
    const header = Buffer.from([type, 0, 0, 0, 0, 0, 0, 0, body.length]);
    header.writeUInt32BE(id, 1);
    return Buffer.concat([header, Buffer.from(body)]);
  };
  far.write(frame(0, 0, '\0\0\0\x01'));
  // Each connection opens and ends, and nobody reads what the home answers.
  for (let id = 1; id <= MAX_WAITING_FRAMES; id++)
    far.write(Buffer.concat([frame(1, id), frame(4, id)]));
  expect(await full.closed).toMatchObject({ on_purpose: false, reason: /did not take/ });
  const { socket, stream } = await websocket();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const link = accept_machine_link(home, stream, 'machine');
  // A frozen box takes bytes and sends none, as this paused socket does.
  socket.pause();
  await vi.advanceTimersByTimeAsync(SILENT_SECONDS * 1000 - 1);
  expect(stream.destroyed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await link.closed).toMatchObject({ on_purpose: false, reason: /silent/ });
});

test('a new link takes over after a valid first message, and the old one finishes its work', async () => {
  const release = Promise.withResolvers<void>();
  const { connect, websocket, ask, answered } = await ends(async (request, response) => {
    if (request.url === '/slow') {
      response.write('first ');
      await release.promise;
    }
    response.end('home');
  });
  const old = await connect();
  await answered();
  const slow = await ask('/slow');
  const stranger = await websocket();
  const refused = new Promise((resolve) => stranger.socket.once('close', resolve));
  stranger.stream.write('not the first message of a link');
  await refused;
  await answered();
  const next = await connect();
  await vi.waitFor(async () => {
    await answered();
    // The home counts what comes over the new link.
    expect((next.socket as unknown as { _socket: Socket })._socket.bytesRead).toBeGreaterThan(100);
  });
  expect(old.socket.readyState).toBe(WebSocket.OPEN);
  release.resolve();
  expect(String(Buffer.concat(await slow.toArray()))).toBe('first home');
  await old.link.closed;
  await answered();
});

test('a home that stops lets an open answer finish, then ends the link', async () => {
  const release = Promise.withResolvers<void>();
  const { home, connect, ask, answered } = await ends(async (request, response) => {
    if (request.url === '/slow') {
      response.write('first ');
      await release.promise;
    }
    response.end('home');
  });
  const { link } = await connect();
  await answered();
  const slow = await ask('/slow');
  home.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
  release.resolve();
  expect(String(Buffer.concat(await slow.toArray()))).toBe('first home');
  expect(await link.closed).toEqual({ on_purpose: true, reason: 'The home stopped.' });
});
