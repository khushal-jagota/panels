/**
 * Holds a cloud computer awake while this machine has something to do. The setup of the computer
 * leaves the command for it in the data folder. No other machine has that file.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OwnedChildProcesses, StopOptions } from '../../../lifecycle/contracts.ts';

const CHECK_MS = 1_000;
/** A command that fails at once must not start again each second. */
const RETRY_MS = 5_000;
/** A command that cannot hold the computer ends at once. */
const TRY_MS = 5_000;
const LONGEST_REASON = 300;
const OPTIONS: SpawnOptions = { stdio: ['ignore', 'ignore', 'pipe'], detached: true };

export function stay_awake_command_path(root: string): string {
  return join(root, 'stay-awake.json');
}
/** Resolves with the reason when the command ends. It runs until somebody stops it, so each end is a fault. */
async function end_of(child: ChildProcess): Promise<string> {
  const ended = Promise.withResolvers<string>();
  let words = '';
  child.stderr?.on('data', (data) => (words = `${words}${data}`.slice(-LONGEST_REASON)));
  child.once('error', (error) => ended.resolve(error.message));
  child.once('close', (code) => ended.resolve(words.trim() || `Its exit code was ${code}.`));
  return await ended.promise;
}
function stop_group(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}
/** For the setup of the computer: runs the command once, with the environment of the machine code. */
export async function try_stay_awake_command(
  [program, ...args]: readonly string[],
  env: Readonly<NodeJS.ProcessEnv>,
): Promise<void> {
  const child = spawn(program!, args, { ...OPTIONS, env });
  const timer = Promise.withResolvers<null>();
  const limit = setTimeout(timer.resolve, TRY_MS, null);
  const reason = await Promise.race([end_of(child), timer.promise]);
  clearTimeout(limit);
  stop_group(child);
  if (reason !== null) throw new Error(`Cannot hold this computer awake: ${reason}`);
}
export interface StayAwakeOptions {
  readonly root: string;
  readonly child_processes: Pick<OwnedChildProcesses, 'spawn'>;
  /** An agent, its background task or a command runs here. */
  readonly works: () => boolean;
  /** The home does not have all output and files yet. */
  readonly sends: () => boolean;
  readonly home_answers: () => boolean;
  /** The home learns it at once, and not with the next regular lease. */
  readonly can_sleep_now: () => void;
}
export class StayAwake {
  private readonly options: StayAwakeOptions;
  private command: readonly string[] = [];
  private child: ChildProcess | null = null;
  private next_start = 0;
  private was_busy = false;
  private reported = '';
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  constructor(options: StayAwakeOptions) {
    this.options = options;
  }
  can_sleep(): boolean {
    return !this.options.works() && !this.options.sends();
  }
  async start(): Promise<void> {
    let text: string;
    try {
      text = await readFile(stay_awake_command_path(this.options.root), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    this.command = JSON.parse(text) as string[];
    if (this.closed) return;
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.check();
  }
  private check(): void {
    const { works, sends, home_answers, can_sleep_now } = this.options;
    // While the home is off, output waits on the disk, and a sleep loses nothing.
    if (works() || (sends() && home_answers())) this.hold();
    else this.release();
    const busy = !this.can_sleep();
    if (this.was_busy && !busy) can_sleep_now();
    this.was_busy = busy;
  }
  private hold(): void {
    if (this.child !== null || performance.now() < this.next_start) return;
    this.next_start = performance.now() + RETRY_MS;
    const [program, ...args] = this.command;
    const child = this.options.child_processes.spawn(program!, args, OPTIONS);
    this.child = child;
    void end_of(child).then((reason) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.reported !== reason) console.error('Cannot hold this computer awake:', reason);
      this.reported = reason;
    });
  }
  private release(): void {
    const child = this.child;
    this.child = null;
    this.reported = '';
    if (child !== null) stop_group(child);
  }
  stop(_options: StopOptions): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    this.release();
    return this.settled();
  }
  async settled(): Promise<void> {}
}
