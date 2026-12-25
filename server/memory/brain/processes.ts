import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import { COMMAND_LIMIT_SECONDS, LOG_LIMIT_BYTES } from './configuration.ts';

export interface CommandResult {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}
export class MemoryCommandFailed extends Error {
  constructor(program: string, { code, out, err }: CommandResult) {
    super(
      `${program} ended with ${code ?? 'a signal'}: ${(err.trim() || out.trim()).slice(-2000)}`,
    );
  }
}
export type Environment = Readonly<Record<string, string>>;

/** `node:readline` also ends a line at U+2028, which the text of a page can hold. */
function each_line(read: (line: string) => void): (text: string) => void {
  let rest = '';
  return (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!;
    for (const line of lines) read(line);
  };
}
export async function run_command(
  children: OwnedChildProcesses,
  argv: readonly string[],
  environment: Environment,
  options: {
    readonly limit_seconds?: number | null;
    readonly signal?: AbortSignal;
    /** Gets each line of the output as it comes. The output is then not kept. */
    readonly on_output_line?: (line: string) => void;
    /** Gets each line of the messages as it comes. */
    readonly on_message_line?: (line: string) => void;
  } = {},
): Promise<CommandResult> {
  options.signal?.throwIfAborted();
  const child = children.spawn(argv[0]!, argv.slice(1), {
    env: { ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  const { on_output_line, on_message_line } = options;
  child
    .stdout!.setEncoding('utf8')
    .on('data', on_output_line ? each_line(on_output_line) : (text: string) => (out += text));
  if (on_message_line) child.stderr!.on('data', each_line(on_message_line));
  child.stderr!.setEncoding('utf8').on('data', (text: string) => (err += text));
  const stop = () => signal_child(child, 'SIGTERM');
  const limit = options.limit_seconds === undefined ? COMMAND_LIMIT_SECONDS : options.limit_seconds;
  const timer = limit === null ? undefined : setTimeout(stop, limit * 1000);
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    const { exited, closed } = child_lifetime(child);
    await exited;
    if (child.pid === undefined) throw new Error(`${argv[0]} did not start`);
    await closed;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
  }
  return { code: child.exitCode, out, err };
}

/** A program that stays on. Its text goes to one log file, and the last large one is kept. */
export function start_program(
  children: OwnedChildProcesses,
  argv: readonly string[],
  environment: Environment,
  log: string,
): ChildProcess {
  mkdirSync(dirname(log), { recursive: true });
  if (existsSync(log) && statSync(log).size > LOG_LIMIT_BYTES) renameSync(log, `${log}.old`);
  const descriptor = openSync(log, 'a', 0o600);
  try {
    return children.spawn(argv[0]!, argv.slice(1), {
      env: { ...environment },
      stdio: ['ignore', descriptor, descriptor],
    });
  } finally {
    closeSync(descriptor);
  }
}

export async function free_port(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no free port');
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}

/**
 * The programs that stay on have their own process groups, so they outlive a server that was
 * killed. The next start ends them. A process counts as ours only while its command line names the
 * program that this file recorded.
 */
export class RecordedProcesses {
  readonly #path: string;
  readonly #running = new Map<number, string>();
  constructor(path: string) {
    this.#path = path;
  }
  add(child: ChildProcess, program: string): void {
    const { pid } = child;
    if (pid === undefined) return;
    this.#running.set(pid, program);
    this.#write();
    void child_lifetime(child).exited.then(() => {
      this.#running.delete(pid);
      this.#write();
    });
  }
  #write(): void {
    atomic_write_json(this.#path, { processes: [...this.#running] });
  }
  async end_leftovers(): Promise<void> {
    if (!existsSync(this.#path)) return;
    const { processes } = JSON.parse(readFileSync(this.#path, 'utf8')) as {
      processes: [number, string][];
    };
    for (const [pid, program] of processes) {
      if (!(await runs(pid, program))) continue;
      process.kill(-pid, 'SIGTERM');
      for (let waited = 0; waited < 100 && (await runs(pid, program)); waited++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      if (await runs(pid, program)) process.kill(-pid, 'SIGKILL');
    }
  }
}
/** True while the command line of the process holds this text. */
export async function runs(pid: number, program: string): Promise<boolean> {
  try {
    // Without -ww, a Mac cuts a long line.
    const { stdout } = await promisify(execFile)('ps', [
      '-ww',
      '-o',
      'command=',
      '-p',
      String(pid),
    ]);
    return stdout.includes(program);
  } catch {
    return false;
  }
}
