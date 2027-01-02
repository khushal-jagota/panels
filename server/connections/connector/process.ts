import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../../core/http/errors.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { CONNECTOR_CALL_MILLISECONDS } from '../configuration.ts';
import type {
  ConnectorCall,
  ConnectorMessage,
  ConnectorReply,
  ConnectorSetup,
  ServiceRefusal,
} from './messages.ts';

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

export const NOT_ANSWERED = 'The service did not answer. Try again.';
/** The connector went away or did not answer in time. The service can have done the work. */
export class ConnectorUnavailable extends HttpError {
  constructor(message: string) {
    super(503, message);
  }
}
export interface ConnectorAnswer {
  status: number;
  body: string;
  refusal: ServiceRefusal | null;
  unanswered: boolean;
  address_refused?: { after_change: boolean };
}
export type ConnectorRequest = Omit<ConnectorCall, 'kind' | 'id'>;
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
  /** Calls that hold this process, also before it is ready. */
  calls: number;
  idle: (() => void) | null;
}
export interface ConnectorSettings extends Omit<
  ConnectorSetup,
  'kind' | 'public_origin' | 'renews_only'
> {
  renews_only?: readonly string[];
  /** Runs when the connector made its store, and before the first call. */
  fill?: () => void;
}
export interface Connector {
  call(
    public_origin: string | null,
    call: ConnectorRequest,
    signal?: AbortSignal,
  ): Promise<ConnectorAnswer>;
  /** Ends after every running call. The next call starts it again. */
  rest(): Promise<void>;
  stop(): Promise<void>;
}
/** Starts the connector process at the first call, and again at the next call if it stopped. */
export class ConnectorProcess implements Connector {
  private running: Running | null = null;
  private changing_address: Promise<void> | null = null;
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
    call: ConnectorRequest,
    signal?: AbortSignal,
  ): Promise<ConnectorAnswer> {
    while (this.changing_address) await this.changing_address;
    // The connector takes its address only at its start.
    if (this.running && public_origin !== null && this.running.public_origin !== public_origin) {
      this.changing_address = this.stop_after_calls(this.running).finally(() => {
        this.changing_address = null;
      });
      await this.changing_address;
    }
    const running = this.running ?? this.start(public_origin ?? 'http://localhost');
    running.calls += 1;
    try {
      await running.ready;
      signal?.throwIfAborted();
      return await this.send_call(running, call, signal);
    } finally {
      running.calls -= 1;
      if (running.calls === 0) running.idle?.();
    }
  }
  private send_call(
    { child, waiting }: Running,
    call: ConnectorRequest,
    signal?: AbortSignal,
  ): Promise<ConnectorAnswer> {
    const id = this.next_id++;
    const cancel = () => send(child, { kind: 'cancel', id });
    signal?.addEventListener('abort', cancel, { once: true });
    return new Promise<ConnectorAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (signal) cancel();
        waiting.delete(id);
        reject(new ConnectorUnavailable(NOT_ANSWERED));
      }, CONNECTOR_CALL_MILLISECONDS);
      waiting.set(id, { resolve, reject, timer });
      send(child, { kind: 'call', id, ...call });
    }).finally(() => signal?.removeEventListener('abort', cancel));
  }
  /** A service can already have an action that runs, so its answer comes first. */
  private async stop_after_calls(running: Running): Promise<void> {
    if (running.calls > 0) await new Promise<void>((resolve) => (running.idle = resolve));
    await this.stop_child(running);
  }

  private start(public_origin: string): Running {
    if (this.closed) throw new ConnectorUnavailable('Regular Staff is stopping.');
    const { fill, renews_only = null, ...setup } = this.setup();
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
        try {
          fill?.();
          return ready.resolve();
        } catch (error) {
          signal_child(child, 'SIGKILL');
          return ready.reject(error);
        }
      }
      if (message.kind === 'refused') {
        console.error('the connector did not start', message.message);
        return ready.reject(new ConnectorUnavailable('Connections did not start. Try again.'));
      }
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      clearTimeout(call.timer);
      if (message.kind !== 'broken') return call.resolve(message);
      console.error('the connector could not do a call', message.message);
      call.reject(new ConnectorUnavailable(NOT_ANSWERED));
    });
    const running: Running = {
      child,
      ready: ready.promise,
      waiting,
      public_origin,
      calls: 0,
      idle: null,
    };
    void child_lifetime(child).exited.then(() => {
      clearTimeout(start_timer);
      if (this.running === running) this.running = null;
      const stopped = new ConnectorUnavailable(NOT_ANSWERED);
      ready.reject(stopped);
      for (const call of waiting.values()) {
        clearTimeout(call.timer);
        call.reject(stopped);
      }
      waiting.clear();
    });
    send(child, { kind: 'setup', public_origin, renews_only, ...setup });
    this.running = running;
    return running;
  }

  private async stop_child(running: Running): Promise<void> {
    if (this.running === running) this.running = null;
    // Node sends no 'close' for a child that its parent disconnects, and the server stop waits for it.
    signal_child(running.child);
    const force = setTimeout(() => signal_child(running.child, 'SIGKILL'), 5_000);
    await child_lifetime(running.child).exited;
    clearTimeout(force);
  }

  async rest(): Promise<void> {
    const { running } = this;
    if (!running) return;
    this.running = null;
    send(running.child, { kind: 'finish' });
    await child_lifetime(running.child).exited;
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
