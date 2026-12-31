/** Looks for MCP servers and copies one, without a wait in the service itself. */
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  child_lifetime,
  OneShotChildren,
  stop_one_shot_child,
} from '../../../lifecycle/owned_processes.ts';
import { HOME_VARIABLES, prepare_copy } from './discovery.ts';
import type {
  ConnectionCopyReadError,
  ConnectionCopyReadResult,
  ExtractedServer,
  RunFolder,
  ScanRequest,
  ScanStep,
} from './discovery.ts';

/** With `copy`, it stops at the server with this ID and sends its key too. */
export type ReadRequest = ScanRequest & { readonly copy?: string };
export type ReadReply = ScanStep | { readonly step: 'done' };
type Reading = Extract<ScanStep, { step: 'reading' }>;

export interface ConnectionLook {
  readonly servers: readonly ExtractedServer[];
  readonly unreadable_programs: readonly string[];
  /** The read that did not come back yet. */
  readonly waiting: { readonly program: string; readonly folder?: string } | null;
}
interface RunningLook {
  readonly servers: ExtractedServer[];
  readonly unreadable: Set<string>;
  reading: Reading | null;
  /** It waits longer than a person looks at an empty page. */
  late: boolean;
  readonly finished: Promise<void>;
}
/** The home waits 10 seconds for a look and 15 for a copy. */
const LOOK_MILLISECONDS = 6_000;
const COPY_MILLISECONDS = 10_000;
const ENTRY = fileURLToPath(new URL('./read_main.ts', import.meta.url));

export class ConnectionReader {
  /** A scope of its own, because the service must not wait for a process that a read holds. */
  private readonly children = new OneShotChildren();
  private running: RunningLook | null = null;
  private readonly account_home: string;
  private readonly environment: Readonly<Record<string, string | undefined>>;
  private readonly options: { readonly entry?: string; readonly look_milliseconds?: number };

  constructor(
    account_home: string,
    environment: Readonly<Record<string, string | undefined>>,
    options: { readonly entry?: string; readonly look_milliseconds?: number } = {},
  ) {
    this.account_home = account_home;
    this.environment = environment;
    this.options = options;
  }

  /** While a look waits, the next one joins it. It gives what it has after a short time. */
  async look(folders: readonly RunFolder[] = []): Promise<ConnectionLook> {
    const look = (this.running ??= this.start_look({ folders }));
    await Promise.race([
      look.finished,
      delay(this.options.look_milliseconds ?? LOOK_MILLISECONDS, undefined, { ref: false }),
    ]);
    const waits = this.running === look;
    if (waits) look.late = true;
    return {
      servers: [...look.servers],
      unreadable_programs: [...look.unreadable].sort(),
      waiting:
        waits && look.reading
          ? {
              program: look.reading.program,
              ...(look.reading.folder ? { folder: look.reading.folder } : {}),
            }
          : null,
    };
  }

  /** The settings of one program and the folder of one run. Null if the read did not end in time. */
  async look_after_start(run: RunFolder): Promise<ConnectionLook | null> {
    const servers: ExtractedServer[] = [];
    const unreadable = new Set<string>();
    const { child, finished } = this.start(
      { only_program: run.program, folders: [run] },
      (step) => {
        if (step.step === 'server') servers.push(step.server);
        else if (step.step === 'unreadable') unreadable.add(step.program);
      },
    );
    const timer = setTimeout(() => stop_one_shot_child(child), COPY_MILLISECONDS);
    try {
      await finished;
      return { servers, unreadable_programs: [...unreadable], waiting: null };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The key stays in memory: it comes over the pipe of the process and goes to the home. */
  async copy(
    id: string,
    revision: string,
  ): Promise<ConnectionCopyReadResult | ConnectionCopyReadError> {
    let server: ExtractedServer | null = null;
    const { late, reading } = this.running ?? {};
    const { child, finished } = this.start(
      { copy: id, ...(late && reading ? { skip: [reading.path] } : {}) },
      (step) => {
        if (step.step === 'server') server = step.server;
      },
    );
    const timer = setTimeout(() => stop_one_shot_child(child), COPY_MILLISECONDS);
    try {
      await finished;
    } catch {
      return {
        ok: false,
        code: 'unreadable',
        message: 'The file on this computer did not open. Try again.',
      };
    } finally {
      clearTimeout(timer);
    }
    return prepare_copy(server, revision, this.environment);
  }

  /** Ends each process now, and does not wait for it. */
  stop(): void {
    this.children.seal();
  }

  private start_look(request: Partial<ReadRequest>): RunningLook {
    const { finished } = this.start(request, (step) => {
      if (step.step === 'reading') look.reading = step;
      else if (step.step === 'server') look.servers.push(step.server);
      else look.unreadable.add(step.program);
    });
    const look: RunningLook = {
      ...{ servers: [], unreadable: new Set<string>(), reading: null, late: false },
      finished: finished.finally(() => (this.running = null)),
    };
    // Nobody waits for a look that ends after its time.
    look.finished.catch(() => {});
    return look;
  }

  private start(
    request: Partial<ReadRequest>,
    heard: (step: ScanStep) => void,
  ): { child: ChildProcess; finished: Promise<void> } {
    const child = this.children.spawn(
      process.execPath,
      ['--no-warnings', this.options.entry ?? ENTRY],
      // No environment and no output: a key or a line of a file must not leave through them.
      { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );
    let done = false;
    child.on('message', (reply: ReadReply) => {
      if (reply.step === 'done') done = true;
      else heard(reply);
    });
    const { closed, exited } = child_lifetime(child);
    child.send(
      {
        account_home: this.account_home,
        environment: Object.fromEntries(
          HOME_VARIABLES.map((name) => [name, this.environment[name]]),
        ),
        ...request,
      } satisfies ReadRequest,
      () => {},
    );
    const finished = (async () => {
      await exited;
      // The last answer can arrive after the exit. A process that never started may not close.
      if (child.pid !== undefined) await closed;
      if (!done) throw new Error('The process that reads the MCP files stopped too early.');
    })();
    return { child, finished };
  }
}
