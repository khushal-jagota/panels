/** The one place that starts the sender. Another way to run it changes only this file and its entry in wrangler.jsonc. */
import type {
  AppleAnswer,
  AppleRequest,
  Database,
  HealthState,
  SenderHealth,
  Services,
} from './contracts.ts';
import { HeldHealth, read_health } from './health.ts';

const PORT = 8080;
/** A home waits ten seconds. */
const ANSWER_MS = 9_000;
const START_MS = 8_000;
const READY_MS = 2_000;
/** Each question needs processor time, and wrangler.jsonc limits it for the whole start. */
const ASK_AGAIN_MS = 250;
/** The first start loads the image. */
const FIRST_ANSWER_MS = 10 * 60_000;
const KEEP_MS = 6 * 3600 * 1000;

interface Container {
  readonly running: boolean;
  start(options: {
    entrypoint: string[];
    env: Record<string, string>;
    enableInternet: boolean;
  }): void;
  destroy(): Promise<void>;
  setInactivityTimeout(ms: number): Promise<void>;
  getTcpPort(port: number): { fetch(url: string, init?: RequestInit): Promise<Response> };
}
interface State {
  container: Container;
  storage: { get(key: string): Promise<unknown>; put(key: string, value: string): Promise<void> };
}
interface Environment {
  /** Changes with each deploy and each new secret. */
  VERSION: { id: string };
  APPLE_KEY?: string;
  PROOF_KEY?: string;
  DB: Database;
}
export interface SenderNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init?: RequestInit): Promise<Response> };
}

export abstract class ContainerHost {
  /** The text of sender.ts. */
  protected abstract readonly source: string;
  private readonly state: State;
  private readonly environment: Environment;
  private ready: Promise<void> | undefined;
  private up = false;
  private readonly health = new HeldHealth();
  constructor(state: State, environment: Environment) {
    this.state = state;
    this.environment = environment;
  }
  /** Starts the sender if necessary. A new version of the service or of the key starts it again. */
  private async start(): Promise<void> {
    const { container, storage } = this.state;
    const version = this.environment.VERSION.id;
    if (container.running && (await storage.get('version')) !== version) await container.destroy();
    const until = Date.now() + START_MS;
    for (;;) {
      try {
        if (!container.running) {
          await storage.put('version', version);
          await storage.put('waits_since', String(Date.now()));
          container.start({
            entrypoint: [
              'node',
              '--input-type=module-typescript',
              '--eval',
              `${this.source}\nserve(${PORT}, process.env.APPLE_KEY ?? '');`,
            ],
            env: { APPLE_KEY: this.environment.APPLE_KEY ?? '' },
            enableInternet: true,
          });
        }
        const answer = await container
          .getTcpPort(PORT)
          .fetch('http://sender/ready', {
            signal: AbortSignal.timeout(Math.max(1, Math.min(READY_MS, until - Date.now()))),
          });
        if (answer.ok) break;
      } catch (error) {
        if (Date.now() > until) return this.give_up(error);
      }
      if (Date.now() > until) return this.give_up(new Error('The sender did not start.'));
      await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    }
    await storage.put('waits_since', '');
    await container.setInactivityTimeout(KEEP_MS);
  }
  /** A sender that runs and does not answer never stops by itself. The next request starts it again. */
  private async give_up(error: unknown): Promise<never> {
    const waits_since = Number((await this.state.storage.get('waits_since')) || 0);
    if (Date.now() - waits_since > FIRST_ANSWER_MS) await this.state.container.destroy();
    throw error;
  }
  private async ask_health(topics: string[]): Promise<SenderHealth> {
    const response = await this.ask('/health', JSON.stringify(topics));
    if (!response.ok) throw new Error('The sender did not answer.');
    return (await response.json()) as SenderHealth;
  }
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/health') {
      const { DB, PROOF_KEY } = this.environment;
      const now = Date.now();
      const read = () => read_health(DB, PROOF_KEY, (topics) => this.ask_health(topics), now);
      return Response.json(await this.health.get(now, read));
    }
    return this.ask(pathname, await request.text());
  }
  private async ask(path: string, body: string): Promise<Response> {
    // The container can stop at any time. A start that still runs is no stop.
    if (this.up && !this.state.container.running) this.ready = undefined;
    if (!this.ready) this.up = false;
    this.ready ??= this.start();
    try {
      await this.ready;
      this.up = true;
    } catch {
      this.ready = undefined;
      // The front must know that Apple surely got nothing.
      const not_sent: AppleAnswer = { status: 0, reason: 'NotStarted', dead_at: null };
      return path === '/send' ? Response.json(not_sent) : new Response(null, { status: 503 });
    }
    try {
      // Only once. A second try can start a second card on the phone.
      return await this.state.container.getTcpPort(PORT).fetch(`http://sender${path}`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(ANSWER_MS),
      });
    } catch {
      this.ready = undefined;
      return new Response(null, { status: 503 });
    }
  }
}

export function sender_of(namespace: SenderNamespace): Pick<Services, 'send' | 'proof_wait' | 'health'> {
  const ask = async (path: string, body?: unknown) => {
    const response = await namespace
      .get(namespace.idFromName('sender'))
      .fetch(`http://sender${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ANSWER_MS),
      });
    if (!response.ok) throw new Error('The sender did not answer.');
    return response.json();
  };
  return {
    send: (request: AppleRequest): Promise<AppleAnswer> => ask('/send', request),
    proof_wait: async (networks) => (await ask('/proof-wait', networks)).wait,
    health: (): Promise<HealthState> => ask('/health'),
  };
}
