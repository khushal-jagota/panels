/** The one place that starts the sender. Another way to run it changes only this file and its entry in wrangler.jsonc. */
import type { AppleRequest, SendAnswer, SenderHealth, Services } from './contracts.ts';

const PORT = 8080;
/** A home waits ten seconds. */
const ANSWER_MS = 9_000;
const START_MS = 8_000;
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
        const answer = await container.getTcpPort(PORT).fetch('http://sender/ready');
        if (answer.ok) break;
      } catch (error) {
        if (Date.now() > until) throw error;
      }
      if (Date.now() > until) throw new Error('The sender did not start.');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await container.setInactivityTimeout(KEEP_MS);
  }
  async fetch(request: Request): Promise<Response> {
    const body = await request.text();
    // The container can stop at any time. A start that still runs is no stop.
    if (this.up && !this.state.container.running) this.ready = undefined;
    if (!this.ready) this.up = false;
    this.ready ??= this.start();
    try {
      await this.ready;
      this.up = true;
      // Only once. A second try can start a second card on the phone.
      return await this.state.container
        .getTcpPort(PORT)
        .fetch(request.url, { method: 'POST', body });
    } catch {
      this.ready = undefined;
      return new Response(null, { status: 503 });
    }
  }
}

export function sender_of(namespace: SenderNamespace): Services['sender'] {
  const ask = async (path: string, body: unknown) => {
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
    send: (request: AppleRequest): Promise<SendAnswer> => ask('/send', request),
    health: (topics: string[]): Promise<SenderHealth> => ask('/health', topics),
  };
}
