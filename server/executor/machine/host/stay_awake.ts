/**
 * Holds a cloud computer awake while this machine has something to do. The setup of the computer
 * leaves the command for it in the data folder. No other machine has that file.
 */
import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OwnedChildProcesses, StopOptions } from '../../../lifecycle/contracts.ts';

const CHECK_MS = 1_000;
/** A command that fails at once must not start again each second. */
const RETRY_MS = 5_000;

export function stay_awake_command_path(root: string): string {
  return join(root, 'stay-awake.json');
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
    const child = this.options.child_processes.spawn(program!, args, {
      stdio: 'ignore',
      detached: true,
    });
    this.child = child;
    child.on('error', (error) => console.warn('Cannot hold this computer awake:', error.message));
    child.once('close', () => {
      if (this.child === child) this.child = null;
    });
  }
  private release(): void {
    const child = this.child;
    this.child = null;
    if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  stop(_options: StopOptions): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    this.release();
    return this.settled();
  }
  async settled(): Promise<void> {}
}
