import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { CONNECTOR_CALL_MILLISECONDS } from '../configuration.ts';
import type { ConnectorMessage, ConnectorReply, ConnectorSetup } from './messages.ts';

const CHILD_ENVIRONMENT_KEYS = [
  'PATH',
  'TMPDIR',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
];
const START_MILLISECONDS = 60_000;

/** The connector went away or did not answer in time. The service can have done the work. */
export class ConnectorUnavailable extends Error {}
export interface ConnectorAnswer {
  status: number;
  body: string;
}
interface Waiting {
  resolve(answer: ConnectorAnswer): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}
interface Running {
  child: ChildProcess;
  ready: Promise<void>;
  waiting: Map<number, Waiting>;
  public_origin: string;
}
export type ConnectorSettings = Omit<ConnectorSetup, 'kind' | 'public_origin'>;
export interface Connector {
  call(
    public_origin: string | null,
    call: { method: string; path: string; headers: Record<string, string>; body: string | null },
  ): Promise<ConnectorAnswer>;
  stop(): Promise<void>;
}
/** Starts the connector process at the first call, and again at the next call if it stopped. */
export class ConnectorProcess implements Connector {
  private running: Running | null = null;
  private next_id = 1;
  private closed = false;
  private readonly children: OwnedChildProcesses;
  private readonly setup: () => ConnectorSettings;

  constructor(children: OwnedChildProcesses, setup: () => ConnectorSettings) {
    this.children = children;
    this.setup = setup;
  }

  async call(
    public_origin: string | null,
    call: { method: string; path: string; headers: Record<string, string>; body: string | null },
  ): Promise<ConnectorAnswer> {
    let running = this.running;
    // The connector takes its address only at its start.
    if (running && public_origin !== null && running.public_origin !== public_origin) {
      await this.stop_child(running);
      running = null;
    }
    running ??= this.start(public_origin ?? 'http://localhost');
    await running.ready;
    const { child, waiting } = running;
    const id = this.next_id++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new ConnectorUnavailable('The service did not answer in time.'));
      }, CONNECTOR_CALL_MILLISECONDS);
      waiting.set(id, { resolve, reject, timer });
      send(child, { kind: 'call', id, ...call });
    });
  }

  private start(public_origin: string): Running {
    if (this.closed) throw new ConnectorUnavailable('Regular Staff is stopping.');
    const setup = this.setup();
    const child = this.children.spawn(
      process.execPath,
      ['--no-warnings', fileURLToPath(new URL('./child.ts', import.meta.url))],
      {
        cwd: setup.directory,
        env: Object.fromEntries(
          CHILD_ENVIRONMENT_KEYS.flatMap((key) =>
            process.env[key] === undefined ? [] : [[key, process.env[key]]],
          ),
        ),
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    const waiting = new Map<number, Waiting>();
    const ready = Promise.withResolvers<void>();
    ready.promise.catch(() => {});
    const start_timer = setTimeout(() => signal_child(child, 'SIGKILL'), START_MILLISECONDS);
    child.on('message', (message: ConnectorReply) => {
      if (message.kind === 'ready') {
        clearTimeout(start_timer);
        return ready.resolve();
      }
      if (message.kind === 'refused')
        return ready.reject(
          new ConnectorUnavailable(`Connections did not start: ${message.message}`),
        );
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      clearTimeout(call.timer);
      if (message.kind === 'broken') call.reject(new ConnectorUnavailable(message.message));
      else call.resolve(message);
    });
    const running: Running = { child, ready: ready.promise, waiting, public_origin };
    void child_lifetime(child).exited.then(() => {
      clearTimeout(start_timer);
      if (this.running === running) this.running = null;
      const stopped = new ConnectorUnavailable('The connections process stopped.');
      ready.reject(stopped);
      for (const call of waiting.values()) {
        clearTimeout(call.timer);
        call.reject(stopped);
      }
      waiting.clear();
    });
    send(child, { kind: 'setup', public_origin, ...setup });
    this.running = running;
    return running;
  }

  private async stop_child(running: Running): Promise<void> {
    if (this.running === running) this.running = null;
    if (running.child.connected) running.child.disconnect();
    const force = setTimeout(() => signal_child(running.child, 'SIGKILL'), 5_000);
    await child_lifetime(running.child).exited;
    clearTimeout(force);
  }

  async stop(): Promise<void> {
    this.closed = true;
    if (this.running) await this.stop_child(this.running);
  }
}
function send(child: ChildProcess, message: ConnectorMessage): void {
  // A stopped child ends every waiting call through its exit.
  if (child.connected) child.send(message, () => {});
}
