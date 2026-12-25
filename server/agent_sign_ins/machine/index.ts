/** The sign-ins that this machine borrows from the home. A secret stays in memory only. */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { HomeSignInOnMachine } from '../../drivers/core/executor.ts';
import { SIGN_IN_NEEDED_CODE } from '../contracts.ts';
import type { AgentSignInMaterial } from '../contracts.ts';

export interface MachineSignInOptions {
  /** A private folder of this machine. */
  readonly folder: string;
  /** Asks the home one time. A refusal has the `code` of the home. */
  readonly ask: (backend_key: string, signal: AbortSignal) => Promise<AgentSignInMaterial>;
  readonly retry_ms?: number;
}
interface Kept {
  readonly secret: string;
  readonly ends_at: number;
  readonly renew_at: number;
}
interface Agent {
  kept: Kept | null;
  state: HomeSignInOnMachine['state'];
  asking: Promise<void> | null;
}
const RETRY_MS = 5_000;
/** A failed turn can still print one of the last secrets. */
const REMEMBERED_SECRETS = 8;
const PRINT_SIGN_IN = fileURLToPath(new URL('./print_sign_in.ts', import.meta.url));

export class MachineSignIns {
  private readonly options: MachineSignInOptions;
  private readonly socket: string;
  private readonly mark: string;
  private in_use: boolean;
  private readonly agents = new Map<string, Agent>();
  private recent: string[] = [];
  private readonly stopping = new AbortController();
  private readonly connections = new Set<Socket>();
  private server: Server | undefined;
  private closed: Promise<void> = Promise.resolve();
  constructor(options: MachineSignInOptions) {
    this.options = options;
    this.socket = join(options.folder, 'sign-in.sock');
    // After an update, a start can run again before the home answers the first time.
    this.mark = join(options.folder, 'uses-home-sign-ins');
    this.in_use = existsSync(this.mark);
  }
  /** What the home says about this machine, each time that it answers. */
  use(in_use: boolean): void {
    if (in_use === this.in_use) return;
    if (in_use) writeFileSync(this.mark, '');
    else rmSync(this.mark, { force: true });
    this.in_use = in_use;
  }
  /** Undefined on a machine that uses its own sign-ins. */
  for_agent(backend_key: string): HomeSignInOnMachine | undefined {
    if (!this.in_use) return undefined;
    const agent = this.agent(backend_key);
    return {
      command: process.execPath,
      args: [PRINT_SIGN_IN, this.socket, backend_key],
      get state() {
        return agent.state;
      },
      secret: () => this.secret(backend_key, this.stopping.signal),
      check: async () => {
        if (current(agent) === null) await this.ask(backend_key, agent);
        return agent.state;
      },
    };
  }
  /** The secrets in use and the last ones, so that nothing that an agent prints keeps them. */
  secrets(): readonly string[] {
    const in_use = [...this.agents.values()].flatMap(({ kept }) => (kept ? [kept.secret] : []));
    return [...new Set([...in_use, ...this.recent])];
  }
  async start(): Promise<void> {
    mkdirSync(this.options.folder, { recursive: true, mode: 0o700 });
    rmSync(this.socket, { force: true });
    const server = createServer((connection) => void this.answer(connection));
    this.server = server;
    this.closed = new Promise((resolve) => server.once('close', resolve));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      const umask = process.umask(0o177);
      try {
        server.listen(this.socket, resolve);
      } finally {
        process.umask(umask);
      }
    });
  }
  async stop(): Promise<void> {
    this.stopping.abort();
    for (const connection of this.connections) connection.destroy();
    if (this.server?.listening) this.server.close();
    else this.closed = Promise.resolve();
    await this.settled();
  }
  async settled(): Promise<void> {
    await this.closed;
    await Promise.all([...this.agents.values()].map(({ asking }) => asking));
  }
  private agent(backend_key: string): Agent {
    let agent = this.agents.get(backend_key);
    if (agent === undefined) {
      agent = { kept: null, state: 'unknown', asking: null };
      this.agents.set(backend_key, agent);
    }
    return agent;
  }
  private async answer(connection: Socket): Promise<void> {
    this.connections.add(connection);
    const gone = new AbortController();
    connection.on('error', () => {});
    connection.once('close', () => {
      this.connections.delete(connection);
      gone.abort();
    });
    for await (const backend_key of createInterface({ input: connection })) {
      const secret = await this.secret(
        backend_key,
        AbortSignal.any([gone.signal, this.stopping.signal]),
      );
      connection.end(JSON.stringify({ secret }));
      return;
    }
  }
  /** Null: only a person at the home can help. While the home is away, this waits. */
  private async secret(backend_key: string, signal: AbortSignal): Promise<string | null> {
    if (!this.in_use) return null;
    const agent = this.agent(backend_key);
    while (!signal.aborted) {
      const kept = current(agent);
      if (kept !== null) {
        if (Date.now() >= kept.renew_at) void this.ask(backend_key, agent);
        return kept.secret;
      }
      await this.ask(backend_key, agent);
      if (agent.state === 'signed_out') return null;
      if (current(agent) === null)
        await sleep(this.options.retry_ms ?? RETRY_MS, undefined, { signal }).catch(() => {});
    }
    return null;
  }
  /** One question for all that wait. Without an answer, the last state stays. */
  private ask(backend_key: string, agent: Agent): Promise<void> {
    agent.asking ??= this.options
      .ask(backend_key, this.stopping.signal)
      .then(
        ({ secret, ends_in_ms, renew_in_ms }) => {
          // Not performance.now(), which stands still while a computer sleeps.
          const now = Date.now();
          this.recent = [secret, ...this.recent.filter((known) => known !== secret)].slice(
            0,
            REMEMBERED_SECRETS,
          );
          agent.state = 'signed_in';
          agent.kept = {
            secret,
            ends_at: now + (ends_in_ms ?? Infinity),
            renew_at: now + (renew_in_ms ?? Infinity),
          };
        },
        (error: unknown) => {
          if (!(error instanceof Error && 'code' in error && error.code === SIGN_IN_NEEDED_CODE))
            return;
          agent.state = 'signed_out';
          agent.kept = null;
        },
      )
      .finally(() => (agent.asking = null));
    return agent.asking;
  }
}
const current = ({ kept }: Agent): Kept | null =>
  kept !== null && Date.now() < kept.ends_at ? kept : null;
