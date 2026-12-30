/**
 * The machine half. `gh` reaches it at a socket and Git at a local port. It passes each request to
 * the home and holds no login. What an agent sends as its login here is only who it is.
 */
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdir, unlink } from 'node:fs/promises';
import type { AddressInfo, Socket } from 'node:net';
import { dirname } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createSecureContext, getCACertificates, TLSSocket } from 'node:tls';
import { NO_ANSWER_MESSAGE } from '../../connections/contracts.ts';
import { was_not_taken } from '../../executor/machine/transport/errors.ts';
import { cut_push, whole_packets } from '../logic/git_refusal.ts';
import { LOGIN_HOSTS } from '../logic/request.ts';
import { make_certificate } from './certificate.ts';
import { CALLER_PREFIX, read_caller, travelling_headers } from './contracts.ts';
import type { RelayAnswer, RelayRequest } from './contracts.ts';

const CERTIFICATE_HOSTS = ['github.com', 'gist.github.com'];
const HOME_IS_AWAY = 'Regular Staff on the server did not answer, so GitHub is not available now.';

export type GitHubCaller = Pick<RelayRequest, 'child' | 'command_run'>;
type NamedCaller = GitHubCaller & Pick<RelayRequest, 'account'>;
export interface MachineGitHubRelayOptions {
  /** Null when nobody running on this machine has that ID and secret. */
  identify(id: string, secret: string): GitHubCaller | null;
  /** Sends one request home. `reply` gets the answer while its body still comes. */
  send(
    request: RelayRequest,
    body: Readable | null,
    reply: (answer: RelayAnswer, body: Readable) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
}
export interface GitHubRelayAddress {
  readonly socket: string;
  readonly port: number;
  readonly certificate: string;
}

export class MachineGitHubRelay {
  private readonly options: MachineGitHubRelayOptions;
  private readonly servers: Server[] = [];
  private readonly sockets = new Set<Socket>();
  private closed = false;
  constructor(options: MachineGitHubRelayOptions) {
    this.options = options;
  }
  async start(socket: string): Promise<GitHubRelayAddress> {
    const { key, certificate } = make_certificate(CERTIFICATE_HOSTS);
    const context = createSecureContext({ key, cert: certificate });
    const for_gh = this.server((request) => {
      const token = /^(?:token|bearer) (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
      return token ? this.caller_of(token) : null;
    });
    // Git already said who it is when it opened the way to the port.
    const callers = new WeakMap<object, NamedCaller>();
    const for_git = this.server((request) => callers.get(request.socket) ?? null);
    const door = this.server(() => null);
    door.on('connect', (request: IncomingMessage, raw: Socket, head: Buffer) => {
      raw.on('error', () => {});
      const basic = /^basic (\S+)$/i.exec(request.headers['proxy-authorization'] ?? '')?.[1];
      const caller = basic ? this.caller_of(Buffer.from(basic, 'base64').toString()) : null;
      if (!caller || !CERTIFICATE_HOSTS.some((host) => request.url === `${host}:443`)) {
        // Git sends its name only after this answer, on the same connection.
        raw.end(
          caller
            ? 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'
            : 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Regular Staff"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
        );
        return;
      }
      if (head.length) raw.unshift(head);
      raw.write('HTTP/1.1 200 Connection established\r\n\r\n');
      const secure = new TLSSocket(raw, { isServer: true, secureContext: context });
      secure.on('error', () => raw.destroy());
      callers.set(secure, caller);
      for_git.emit('connection', secure);
    });
    await mkdir(dirname(socket), { recursive: true, mode: 0o700 });
    await unlink(socket).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await new Promise<void>((resolve, reject) => {
      for_gh.once('error', reject);
      const mask = process.umask(0o177);
      try {
        for_gh.listen(socket, resolve);
      } finally {
        process.umask(mask);
      }
    });
    await new Promise<void>((resolve, reject) => {
      door.once('error', reject);
      door.listen(0, '127.0.0.1', resolve);
    });
    return { socket, port: (door.address() as AddressInfo).port, certificate };
  }
  private caller_of(login: string): NamedCaller | null {
    const named = read_caller(login);
    const caller = named && this.options.identify(named.id, named.secret);
    return caller && { ...caller, account: named.account };
  }
  private server(who: (request: IncomingMessage) => NamedCaller | null): Server {
    // A push or a download can take longer than the usual limit of Node.
    const server = http.createServer({ requestTimeout: 0 }, (request, response) => {
      void this.pass(request, response, who(request)).catch((error: unknown) => {
        if (response.destroyed) return;
        if (response.headersSent) return void response.destroy();
        const unknown = changes(request) && !was_not_taken(error);
        if (!this.closed)
          console.warn(
            'a GitHub request did not reach the home',
            error instanceof Error ? error.name : '',
          );
        if (unknown && is_push(request)) {
          response.writeHead(200, { 'content-type': 'application/x-git-receive-pack-result' });
          return void response.end(cut_push(PUSH_AGAIN));
        }
        refuse(response, 502, unknown ? NO_ANSWER_MESSAGE : HOME_IS_AWAY);
      });
    });
    server.on('connection', (socket: Socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    server.on('clientError', (_error, socket) => socket.destroy());
    this.servers.push(server);
    return server;
  }
  private async pass(
    request: IncomingMessage,
    response: ServerResponse,
    caller: NamedCaller | null,
  ): Promise<void> {
    const host = (request.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    const sends = request.method !== 'GET' && request.method !== 'HEAD';
    if (!LOGIN_HOSTS.has(host)) return await pass_outside(host, request, response);
    if (!caller) {
      request.resume();
      return refuse(
        response,
        401,
        'Only a running agent of Regular Staff can use this GitHub access. If GH_TOKEN or GITHUB_TOKEN is set, unset it.',
      );
    }
    const stop = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) stop.abort(new Error('The program went away.'));
    });
    await this.options.send(
      {
        ...caller,
        host,
        method: request.method!,
        path: request.url!,
        headers: travelling_headers(request.rawHeaders, ['authorization']),
      },
      sends ? request : null,
      async (answer, body) => {
        response.writeHead(answer.status, [...answer.headers]);
        response.flushHeaders();
        const fixed = answer.headers.some(
          (name, index) => index % 2 === 0 && /^content-(?:length|encoding)$/i.test(name),
        );
        if (!is_push(request) || answer.status !== 200 || fixed)
          return await pipeline(body, response);
        await pipeline(async function* () {
          try {
            yield* whole_packets(body);
          } catch {
            yield cut_push(PUSH_AGAIN);
          }
        }, response);
      },
      stop.signal,
    );
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const socket of this.sockets) socket.destroy();
    await Promise.all(
      this.servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }
}
/** A company's GitHub server can have a certificate that only the computer trusts. */
let trusted: string[] | undefined;
const trusted_certificates = (): string[] =>
  (trusted ??= [...getCACertificates('default'), ...getCACertificates('system')]);
/**
 * Files that GitHub keeps elsewhere, such as logs: their address already opens them. Also a GitHub
 * Enterprise server, which takes the login that `gh` has for it on this machine.
 */
async function pass_outside(
  host: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const outside = https.request({
    host,
    ca: trusted_certificates(),
    method: request.method,
    path: request.url,
    headers: [
      'Host',
      host,
      ...travelling_headers(request.rawHeaders, own_login(request) ? ['authorization'] : []),
    ],
  });
  response.once('close', () => outside.destroy());
  const answer = new Promise<IncomingMessage>((resolve, reject) => {
    outside.once('response', resolve);
    outside.once('error', reject);
  });
  answer.catch(() => {});
  void pipeline(request, outside).catch(() => {});
  const reply = await answer;
  response.writeHead(reply.statusCode!, travelling_headers(reply.rawHeaders));
  await pipeline(reply, response);
}
/** Git sends only what GitHub does not have, so a second push does nothing twice. */
const PUSH_AGAIN = 'The push was cut. Push again. That is safe, also if the first push arrived.';
const is_push = ({ method, url }: IncomingMessage): boolean =>
  method === 'POST' && /\/git-receive-pack$/.test(url ?? '');
const changes = ({ method, url }: IncomingMessage): boolean =>
  method !== 'GET' && method !== 'HEAD' && !/\/git-upload-pack$/.test(url ?? '');
const own_login = (request: IncomingMessage): boolean =>
  (request.headers.authorization ?? '').includes(CALLER_PREFIX);
function refuse(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ message }));
}
