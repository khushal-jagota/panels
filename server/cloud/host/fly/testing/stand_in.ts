/** A stand-in for Fly on this computer. It refuses and answers as Fly does, and runs real commands. */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

interface StandInBox {
  status: string;
  backend: 'sprites_1' | 'sprites_2';
  link: { service: string; command: string[]; starts: number } | null;
}
export interface Refusal {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}
export class FlyStandIn {
  readonly boxes = new Map<string, StandInBox>();
  /** The keys that Fly takes now, with the second when each ends. */
  readonly logins = new Map<string, number>();
  /** The requests that a test wants refused, by method and path. */
  readonly refusals = new Map<string, Refusal>();
  readonly exec_bytes: number[] = [];
  /** The link program cuts each new link. */
  link_cuts = false;
  new_boxes_on: StandInBox['backend'] = 'sprites_2';
  private readonly link_keys = new Map<string, string>();
  private readonly sockets = new WebSocketServer({ noServer: true });
  private readonly server = createServer((request, response) => {
    void this.answer(request).then(({ status, body, headers }) => {
      response.writeHead(status, headers).end(body === undefined ? '' : body_text(body));
    });
  });

  async start(): Promise<string> {
    this.server.on('upgrade', (request, socket, head) => {
      if (request.url!.startsWith('/link/')) {
        const host = request.url!.split('/')[2]!;
        if (this.link_cuts || !this.linked_box(host)) return void socket.destroy();
      }
      const refused = this.refused_upgrade(request);
      if (refused) {
        const text = body_text(refused.body);
        socket.end(
          `HTTP/1.1 ${refused.status} Refused\r\nContent-Length: ${text.length}\r\n\r\n${text}`,
        );
        return;
      }
      this.sockets.handleUpgrade(request, socket, head, (opened) => {
        const url = new URL(request.url!, 'http://fly');
        if (url.pathname.startsWith('/link/')) {
          opened.send(Buffer.from('ready '));
          opened.on('message', (data) => opened.send(data));
        } else this.exec(opened, url.searchParams.getAll('cmd'));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `${this.origin()}/v1`;
  }
  async stop(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
  private origin(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  /** The first part of the host name, in the place of the whole name. */
  private address(name: string, service = 'http'): string {
    const host = service === 'http' ? `${name}-x1y2z` : `${service}--${name}--default--acorn-books`;
    return `${this.origin()}/link/${host}`;
  }
  /** No name system knows a part of more than 63 characters. */
  private linked_box(host: string): string | undefined {
    if (host.length > 63) return undefined;
    return [...this.boxes].find(
      ([name, { link }]) => link && this.address(name, link.service).endsWith(`/${host}`),
    )?.[0];
  }
  private refused_upgrade(request: IncomingMessage): Refusal | null {
    const key = key_of(request);
    const [, area, , name] = new URL(request.url!, 'http://fly').pathname.split('/');
    if (area === 'link') {
      const box = this.linked_box(request.url!.split('/')[2]!);
      return this.link_keys.get(key) === box ? null : UNAUTHORIZED;
    }
    if (!this.logins.has(key)) return UNAUTHORIZED;
    const box = this.boxes.get(name!);
    return box ? (box.status === 'deleting' ? DELETED : null) : NOT_FOUND;
  }
  private async answer(
    request: IncomingMessage,
  ): Promise<Refusal | { status: number; body?: unknown; headers?: undefined }> {
    let text = '';
    for await (const part of request) text += String(part);
    const body = text ? (JSON.parse(text) as Record<string, any>) : {};
    const url = new URL(request.url!, 'http://fly');
    const key = key_of(request);
    if (!this.logins.has(key)) return UNAUTHORIZED;
    if (request.headers['sprites-api-version'] !== '2026-12-01')
      return { status: 400, body: { error: 'wrong version' } };
    const asked = `${request.method} ${url.pathname.slice('/v1'.length)}`;
    const refused = this.refusals.get(asked);
    if (refused) return refused;
    if (asked === 'GET /tokens/self') {
      const expires_at = new Date(this.logins.get(key)! * 1000).toISOString();
      return { status: 200, body: { expires_at, max_child_ttl: 31_536_000 } };
    }
    if (asked === 'POST /tokens') {
      const [name] = Object.keys(body.sprites as object);
      const token = `link-key-${this.link_keys.size}`;
      this.link_keys.set(token, name!);
      return { status: 201, body: { token } };
    }
    if (asked === 'POST /sprites') {
      const name = body.name as string;
      if (this.boxes.has(name))
        return { status: 409, body: { error: 'name in use', code: 'already_exists' } };
      this.boxes.set(name, { status: 'running', backend: this.new_boxes_on, link: null });
      return { status: 201, body: { name, backend: this.new_boxes_on } };
    }
    if (asked === 'GET /sprites') {
      const names = [...this.boxes.keys()];
      const start = Number(url.searchParams.get('continuation_token') ?? 0);
      const next = start + 2 < names.length ? String(start + 2) : null;
      const sprites = names
        .slice(start, start + 2)
        .map((name) => ({ name, status: this.boxes.get(name)!.status }));
      return { status: 200, body: { sprites, next_continuation_token: next } };
    }
    const [, , , name, , service, action] = url.pathname.split('/');
    const box = this.boxes.get(name!);
    if (!box) return NOT_FOUND;
    if (asked === `GET /sprites/${name}`)
      return {
        status: 200,
        body: { name, status: box.status, backend: box.backend, url: this.address(name!) },
      };
    if (asked === `DELETE /sprites/${name}`) {
      this.boxes.delete(name!);
      return { status: 204 };
    }
    if (request.method === 'PUT')
      box.link = {
        service: service!,
        command: body.process.argv as string[],
        starts: box.link?.starts ?? 0,
      };
    if (!box.link)
      return { status: 404, body: { error: 'no such service', code: 'service_not_found' } };
    if (action === 'restart') box.link.starts += 1;
    return { status: 200, body: { data: { public_url: this.address(name!, service) } } };
  }
  private exec(socket: WebSocket, command: string[]): void {
    // macOS has no `timeout`, and a test does not wait for ten minutes.
    if (command[0] !== 'timeout') throw new Error('A command without an end keeps its box awake.');
    const [program, ...rest] = command.slice(2);
    const child = spawn(program!, rest, { stdio: 'pipe' });
    let received = 0;
    socket.send(JSON.stringify({ type: 'session_info', session_id: '1', tty: false }));
    child.stdin.on('error', () => undefined);
    socket.on('message', (data: Buffer) => {
      if (data[0] === 4) return void child.stdin.end();
      received += data.length - 1;
      child.stdin.write(data.subarray(1));
    });
    child.stdout.on('data', (data: Buffer) => socket.send(Buffer.concat([Buffer.of(1), data])));
    child.stderr.on('data', (data: Buffer) => socket.send(Buffer.concat([Buffer.of(2), data])));
    child.once('close', (code) => {
      this.exec_bytes.push(received);
      socket.send(Buffer.of(3, code ?? 255));
      socket.close();
    });
  }
}
const UNAUTHORIZED: Refusal = { status: 401, body: { error: 'authentication failed' } };
const DELETED: Refusal = { status: 409, body: { error: 'Sprite deleted' } };
const NOT_FOUND: Refusal = { status: 404, body: { error: 'sprite not found', code: 'not_found' } };
const key_of = (request: IncomingMessage): string =>
  (request.headers.authorization ?? '').replace('Bearer ', '');
/** A `Buffer` goes out as it is, so a test can send an answer that is cut off. */
const body_text = (body: unknown): string => {
  if (Buffer.isBuffer(body)) return body.toString();
  return Array.isArray(body)
    ? body.map((line) => JSON.stringify(line)).join('\n')
    : JSON.stringify(body);
};
