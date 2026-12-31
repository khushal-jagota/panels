/**
 * GBrain reads the services with plain HTTPS and a login. It gets no login. Its process has this
 * door as its proxy and a pass that names one account, and the door gives each request to `ask`.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as create_tls_server } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionOperations } from '../../connections/service.ts';
import { private_requests, read_body } from '../../memory/private_requests.ts';
import { certificate_for } from './certificate.ts';

/** Where GBrain finds each service, and the start of the path that Connections adds itself. */
const HOSTS: Readonly<Record<string, { readonly path: string; readonly services: string[] }>> = {
  'gmail.googleapis.com': { path: '/gmail/v1', services: ['gmail'] },
  'www.googleapis.com': { path: '/calendar/v3', services: ['googlecalendar'] },
  'people.googleapis.com': { path: '/v1', services: ['googlecontacts'] },
  'slack.com': { path: '/api', services: ['slack', 'slackbot'] },
  'api.fireflies.ai': { path: '', services: ['fireflies'] },
  'api.github.com': { path: '', services: ['github'] },
};
/** GBrain asks Google whose login a source of contacts has. Regular Staff knows that itself. */
const WHO = { host: 'openidconnect.googleapis.com', path: '/v1/userinfo' };
export const PASS_NAME = 'REGULAR_STAFF_PASS';

/** An account with the sign-in that it has now. */
export type Login = ReturnType<ConnectionOperations['accounts']['read']>;
export interface DoorAccount {
  /** The login that the account had when the reading began. */
  readonly login: Login;
  readonly service: string;
  /** For Google the address. */
  readonly person: string;
  readonly on_answer?: (answer: DoorAnswer) => void;
}
export interface DoorRequest {
  readonly method: string;
  readonly endpoint: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body?: unknown;
}
export interface DoorAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}
export type AskAccount = (account: DoorAccount, request: DoorRequest) => Promise<DoorAnswer>;
const refused = (status: number, message: string): DoorAnswer => ({
  ...{ status, headers: {} },
  body: { error: { code: status, message } },
});

interface OpenDoor {
  readonly server: Server;
  readonly folder: string;
  readonly settings: Readonly<Record<string, string>>;
}
export class Door {
  readonly #ask: AskAccount;
  readonly #accounts = new Map<string, DoorAccount>();
  readonly #sockets = new Set<Socket>();
  #open: Promise<OpenDoor> | null = null;
  constructor(ask: AskAccount) {
    this.#ask = ask;
  }
  /** The settings of a process that reads this account. */
  async settings(account: DoorAccount): Promise<Record<string, string>> {
    const { settings } = await (this.#open ??= this.#make());
    const known = [...this.#accounts].find(
      ([, { login, person }]) =>
        login.account_id === account.login.account_id && person === account.person,
    );
    const pass = known?.[0] ?? randomBytes(24).toString('hex');
    this.#accounts.set(pass, account);
    return { ...settings, [PASS_NAME]: pass };
  }
  async close(): Promise<void> {
    this.#accounts.clear();
    if (this.#open === null) return;
    const { server, folder } = await this.#open;
    for (const socket of this.#sockets) socket.destroy();
    server.close();
    await rm(folder, { recursive: true, force: true });
  }

  async #make(): Promise<OpenDoor> {
    const hosts = [...Object.keys(HOSTS), WHO.host];
    const { key, certificate } = certificate_for(hosts);
    const inside = create_tls_server(
      { key, cert: certificate },
      private_requests((request, response) => this.#answer(request, response)),
    );
    const server = createServer((_, response) => response.writeHead(404).end());
    server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.on('error', () => {}).on('close', () => this.#sockets.delete(socket));
    });
    server.on('connect', ({ url = '' }, socket) => {
      if (!hosts.some((host) => url === `${host}:443`))
        return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      inside.emit('connection', socket);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(0, '127.0.0.1', resolve);
    });
    const folder = await mkdtemp(join(tmpdir(), 'memory-door-'));
    const path = join(folder, 'certificate.pem');
    await writeFile(path, certificate);
    const { port } = server.address() as AddressInfo;
    return {
      ...{ server, folder },
      settings: {
        HTTPS_PROXY: `http://127.0.0.1:${port}`,
        NODE_EXTRA_CA_CERTS: path,
      },
    };
  }
  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const answer = await this.#answer_to(request).catch((error: unknown) => {
      console.error('The memory could not ask a service', error);
      return refused(502, 'Regular Staff could not ask the service.');
    });
    response.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
    response.end(JSON.stringify(answer.body));
  }
  async #answer_to(request: IncomingMessage): Promise<DoorAnswer> {
    const sent = await read_body(request);
    const { host = '', authorization = '' } = request.headers;
    const account = this.#accounts.get(authorization.replace(/^Bearer /i, ''));
    if (account === undefined) return refused(401, 'This is not a pass of Regular Staff.');
    const { pathname, searchParams } = new URL(request.url ?? '/', 'https://door');
    const { service, person } = account;
    if (host === WHO.host && pathname === WHO.path)
      return {
        ...{ status: 200, headers: {} },
        body: { sub: person, email: person, email_verified: true },
      };
    const known = HOSTS[host];
    if (!known?.services.includes(service) || !pathname.startsWith(known.path + '/'))
      return refused(403, 'This pass is for another service.');
    // Connections takes each field of a query one time, so the other values would be lost.
    if (new Set(searchParams.keys()).size < searchParams.size)
      return refused(400, 'Regular Staff does not take a field two times.');
    const answer = await this.#ask(account, {
      method: request.method ?? 'GET',
      endpoint: pathname.slice(known.path.length),
      query: Object.fromEntries(searchParams),
      ...(sent.length ? { body: JSON.parse(sent.toString()) } : {}),
    });
    account.on_answer?.(answer);
    return answer;
  }
}
