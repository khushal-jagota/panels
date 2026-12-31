/** The Mac end. GBrain's own helper reads the messages and contacts, and this carries its answers. */
import { cp, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type WebSocket from 'ws';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import { MachineRelay } from '../../executor/relay.ts';
import type { MacSourcesRequest, MacSourcesResult } from '../../executor/wire.generated.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { MacSource } from '../contracts.ts';
import { free_port, lasting_port, run_command } from '../command.ts';
import { HELPER_APP_NAME } from './helper_app.ts';

/**
 * The helper trusts each request from its own Mac, also one that sends a message or changes a
 * contact. The requests of the home come from this Mac too, so only these reads pass.
 */
const READS: ReadonlySet<string> = new Set([
  '/v1/sources',
  '/v1/imessage/threads',
  '/v1/imessage/thread',
  '/v1/contacts/changes',
]);
const SETTINGS_PAGES: Readonly<Record<MacSource, string>> = {
  imessage: 'Privacy_AllFiles',
  contacts: 'Privacy_Contacts',
};
const HELPER_START_SECONDS = 15;
/** The helper waits this long for the answer of the person to macOS. */
const CONTACTS_ANSWER_SECONDS = 330;

interface HelperConfig {
  port: number;
  tokens: { name: string; verifier: string; scopes: string[] }[];
  sources: Record<string, { enabled: boolean }>;
}
export interface MacHelperOptions {
  readonly packaged_app: string;
  /** The home folder of the person. */
  readonly home: string;
  readonly children: OwnedOneShotChildren;
  open_channel(id: string): Promise<WebSocket>;
}

export class MacHelper {
  readonly #options: MacHelperOptions;
  readonly #app: string;
  readonly #config_file: string;
  readonly #door: http.Server;
  #port = 0;
  #relay: MachineRelay | null = null;
  #work: Promise<unknown> = Promise.resolve();
  constructor(options: MacHelperOptions) {
    this.#options = options;
    this.#app = join(options.home, 'Applications', HELPER_APP_NAME);
    this.#config_file = join(options.home, 'Library/Application Support/GBrain Helper/config.json');
    this.#door = http.createServer((request, response) => this.#pass(request, response));
  }

  /** Brings this Mac to what the home wants. It opens a channel if the home has none. */
  answer(request: MacSourcesRequest): Promise<MacSourcesResult> {
    const work = this.#work.then(async () => {
      try {
        await this.#bring(request);
        return { error: null };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    });
    this.#work = work;
    return work;
  }
  async stop(): Promise<void> {
    this.#relay?.close('The machine stopped.');
    this.#door.closeAllConnections();
  }
  async settled(): Promise<void> {
    await this.#work;
  }

  async #bring(request: MacSourcesRequest): Promise<void> {
    const is_on = request.imessage || request.contacts;
    const is_new = is_on && (await this.#install());
    if (!existsSync(this.#app)) return;
    await this.#configure(request);
    if (!is_on) {
      this.#relay?.close('Both sources are off.');
      if (await this.#answers()) await this.#must([this.#program, 'unregister']);
      return;
    }
    if (is_new || !(await this.#answers())) await this.#start();
    if (request.show !== null) await this.#show(request.show);
    if (request.channel === null) return;
    const socket = await this.#options.open_channel(request.channel);
    this.#relay?.close('The home opened a new channel.');
    this.#relay = new MachineRelay(socket, async (stream: Duplex) => {
      this.#door.emit('connection', stream);
    });
  }

  get #program(): string {
    return join(this.#app, 'Contents/MacOS/gbrain-apple-helper');
  }
  /** An app of the same name that is not ours stays as it is. */
  async #install(): Promise<boolean> {
    const { packaged_app } = this.#options;
    if (existsSync(this.#app)) {
      const [ours, present] = [
        await this.#signature(packaged_app),
        await this.#signature(this.#app),
      ];
      if (present.team !== ours.team)
        throw new Error('This Mac has another GBrain Helper. Remove it, then try again.');
      if (present.code === ours.code) return false;
    }
    await mkdir(join(this.#options.home, 'Applications'), { recursive: true });
    const next = `${this.#app}.new`;
    await rm(next, { recursive: true, force: true });
    await cp(packaged_app, next, { recursive: true, verbatimSymlinks: true });
    await rm(this.#app, { recursive: true, force: true });
    await rename(next, this.#app);
    return true;
  }
  async #signature(app: string) {
    const { err } = await this.#run(['/usr/bin/codesign', '--display', '--verbose=4', app]);
    const read = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(err)?.[1] ?? null;
    return { team: read('TeamIdentifier'), code: read('CDHash') };
  }

  /** A running helper takes a change of its keys and sources with the next request. */
  async #configure({ key_sha256, imessage, contacts }: MacSourcesRequest): Promise<void> {
    const saved = existsSync(this.#config_file)
      ? (JSON.parse(await readFile(this.#config_file, 'utf8')) as HelperConfig)
      : null;
    this.#port = saved?.port ?? (await free_port(lasting_port()));
    const config: HelperConfig = {
      ...saved,
      port: this.#port,
      tokens: [
        ...(saved?.tokens ?? []).filter(({ name }) => name !== 'panels'),
        { name: 'panels', verifier: key_sha256, scopes: ['read:imessage', 'read:contacts'] },
      ],
      sources: { imessage: { enabled: imessage }, contacts: { enabled: contacts } },
    };
    await mkdir(join(this.#config_file, '..'), { recursive: true, mode: 0o700 });
    atomic_write_json(this.#config_file, { ...config });
  }

  async #start(): Promise<void> {
    const said = await this.#must([this.#program, 'register']);
    if (said.includes('switched off'))
      throw new Error('Turn on GBrain Helper in System Settings, under Login Items.');
    for (let waited = 0; waited < HELPER_START_SECONDS * 4; waited++) {
      if (await this.#answers()) return;
      this.#options.children.signal.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('GBrain Helper did not start.');
  }
  async #answers(): Promise<boolean> {
    try {
      return (await this.#ask('/health')).ok;
    } catch {
      return false;
    }
  }
  #ask(path: string, options: { readonly seconds?: number; readonly body?: object } = {}) {
    return fetch(`http://127.0.0.1:${this.#port}${path}`, {
      signal: AbortSignal.any([
        this.#options.children.signal,
        AbortSignal.timeout((options.seconds ?? 3) * 1000),
      ]),
      ...(options.body && {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(options.body),
      }),
    });
  }

  /**
   * For contacts, macOS asks the person, but only the first time. For messages it never asks, and it
   * lists the helper only after the helper tried to read. The home looked at its state before.
   */
  async #show(source: MacSource): Promise<void> {
    if (source === 'contacts') {
      const answer = await this.#ask('/v1/admin/contacts', { body: { action: 'status' } });
      const { contacts } = (await answer.json()) as { contacts: string };
      if (contacts === 'not_determined') {
        // The dialog stays open until the person answers, so nothing waits for it.
        const setup = { body: { action: 'setup' }, seconds: CONTACTS_ANSWER_SECONDS };
        void this.#ask('/v1/admin/contacts', setup).catch(() => {});
        return;
      }
    }
    const page = `x-apple.systempreferences:com.apple.preference.security?${SETTINGS_PAGES[source]}`;
    await this.#must(['/usr/bin/open', page]);
  }
  #pass(request: http.IncomingMessage, response: http.ServerResponse): void {
    const url = URL.parse(request.url!, 'http://helper');
    if (request.method !== 'GET' || url === null || !READS.has(url.pathname)) {
      response.writeHead(403).end();
      return;
    }
    const { authorization } = request.headers;
    const asked = http.get(
      {
        host: '127.0.0.1',
        port: this.#port,
        // GBrain writes a space as "+", and the helper then looks for a chat with a plus in its id.
        path: url.pathname + url.search.replaceAll('+', '%20'),
        agent: false,
        headers: authorization === undefined ? {} : { authorization },
      },
      (answer) => {
        response.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(response);
        answer.on('error', () => response.destroy());
      },
    );
    asked.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.once('close', () => asked.destroy());
  }

  #run(argv: readonly string[]) {
    const { children, home } = this.#options;
    return run_command(
      children,
      argv,
      { PATH: '/usr/bin:/bin', HOME: home },
      { limit_seconds: 30, signal: children.signal },
    );
  }
  async #must(argv: readonly string[]): Promise<string> {
    const { code, out, err } = await this.#run(argv);
    if (code !== 0) throw new Error(`GBrain Helper: ${(err.trim() || out.trim()).slice(-300)}`);
    return out;
  }
}
