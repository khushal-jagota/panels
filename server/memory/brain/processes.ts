import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { child_lifetime } from '../../lifecycle/owned_processes.ts';
import type { Environment } from '../command.ts';
import { LOG_LIMIT_BYTES } from './configuration.ts';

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
