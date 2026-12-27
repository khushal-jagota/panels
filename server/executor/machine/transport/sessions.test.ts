/** A preview channel must outlive the idle timer of the pooled read socket before it. */
import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { HttpSessions, read_bounded, read_bounded_json } from './sessions.ts';
import { NOT_TAKEN } from '../../../core/http/not_taken.ts';
import { was_not_taken } from './errors.ts';
import { CONNECTORS } from './http.ts';

afterEach(() => {
  vi.useRealTimers();
});

test('the pools keep a preview channel past its idle timeout, and outlive a home that leaves a request waiting', async () => {
  await lose_the_home_while_a_request_waits();
  await tell_what_was_not_taken();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const server = createServer((_request, response) => response.end('ok'));
  const channels = new WebSocketServer({ server });
  channels.on('connection', (peer) => peer.on('message', (data) => peer.send(data)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sessions = new HttpSessions(origin, CONNECTORS);
  try {
    await sessions.request({ loop: 'reads', method: 'GET', path: '/read' }, {}, (reply) =>
      read_bounded(reply, 16),
    );
    const channel = await sessions.websocket('/channel', {});
    vi.advanceTimersByTime(16_000);
    channel.send('still here');
    const echo = await new Promise<string>((resolve, reject) => {
      channel.once('message', (data) => resolve(String(data)));
      channel.once('close', (code) => reject(new Error(`Preview channel closed (${code})`)));
    });
    expect(echo).toBe('still here');
  } finally {
    vi.useRealTimers();
    await sessions.close();
    channels.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/**
 * Node keeps a queued request that could not open the link in its queue. It hands that request a
 * later socket, and the request then reports a second error. Unheard, that ends machine code.
 */
async function lose_the_home_while_a_request_waits(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'link-'));
  const socket_path = join(folder, 'server.sock');
  const held: ServerResponse[] = [];
  let hold = true;
  const server = createServer((_request, response) => {
    if (hold) held.push(response);
    else response.end('ok');
  });
  const listen = () => new Promise<void>((resolve) => server.listen(socket_path, resolve));
  const sessions = new HttpSessions(socket_path, CONNECTORS);
  // The poll pool holds one socket, so a second request waits for it.
  const poll = () =>
    sessions.request({ loop: 'poll', method: 'GET', path: '/poll' }, {}, (reply) =>
      read_bounded(reply, 16),
    );
  try {
    await listen();
    const first = expect(poll()).rejects.toThrow('socket hang up');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    const waiting = expect(poll()).rejects.toThrow('ENOENT');
    server.close();
    rmSync(socket_path, { force: true });
    server.closeAllConnections();
    await Promise.all([first, waiting]);
    hold = false;
    await listen();
    expect(String(await poll())).toBe('ok');
    expect(String(await poll())).toBe('ok');
  } finally {
    await sessions.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(folder, { recursive: true, force: true });
  }
}

test('a gzip JSON read decodes, bounds the decoded bytes, and refuses other encodings', async () => {
  const text = JSON.stringify({ skills: 'x'.repeat(4096) });
  const replies: Record<string, { encoding?: string; body: Buffer }> = {
    '/plain': { body: Buffer.from(text) },
    '/gzip': { encoding: 'gzip', body: gzipSync(text) },
    '/broken': { encoding: 'gzip', body: Buffer.from('not gzip') },
    // A gzip body cut mid-stream ends cleanly with no error.
    '/truncated': { encoding: 'gzip', body: gzipSync(text).subarray(0, 40) },
    '/brotli': { encoding: 'br', body: Buffer.from(text) },
  };
  const asked: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    asked.push(request.headers['accept-encoding']);
    const reply = replies[request.url!]!;
    if (reply.encoding) response.setHeader('Content-Encoding', reply.encoding);
    response.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const sessions = new HttpSessions(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    CONNECTORS,
  );
  const read = (path: string, limit: number) =>
    sessions.request(
      { loop: 'reads', method: 'GET', path, headers: { 'Accept-Encoding': 'gzip' } },
      {},
      (reply) => read_bounded_json(reply, limit),
    );
  try {
    expect(String(await read('/plain', text.length))).toBe(text);
    expect(String(await read('/gzip', text.length))).toBe(text);
    expect(gzipSync(text).length).toBeLessThan(text.length - 1);
    await expect(read('/gzip', text.length - 1)).rejects.toThrow('exceeds its size bound');
    await expect(read('/broken', text.length)).rejects.toThrow('not valid gzip');
    await expect(read('/truncated', text.length)).rejects.toThrow('not valid gzip');
    await expect(read('/brotli', text.length)).rejects.toThrow('unsupported encoding: br');
    expect(asked.every((value) => value === 'gzip')).toBe(true);
  } finally {
    await sessions.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// Risk: an action that ran is sent again, or one that did not run is told as unclear.
/** A failure counts as not taken only without a connection or with the mark of the home. */
async function tell_what_was_not_taken(): Promise<void> {
  const server = createServer((request, response) => {
    if (request.url === '/lost') return void request.socket.destroy();
    if (request.url === '/refused') response.writeHead(503, NOT_TAKEN);
    else response.writeHead(502);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sessions = new HttpSessions(origin, CONNECTORS);
  const not_taken = (path: string) =>
    sessions
      .request({ loop: 'services', method: 'POST', path }, {}, async (reply) => {
        reply.resume();
        throw new Error(`HTTP ${reply.statusCode}`);
      })
      .then(
        () => null,
        (error: unknown) => was_not_taken(error),
      );
  try {
    expect(await not_taken('/refused')).toBe(true);
    expect(await not_taken('/proxy')).toBe(false);
    expect(await not_taken('/lost')).toBe(false);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    expect(await not_taken('/refused')).toBe(true);
  } finally {
    await sessions.close();
  }
}
