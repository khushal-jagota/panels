import { execFile } from 'node:child_process';
import { freemem } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

/** Named for the page, because the feature itself is the memory. */
export class TooLittleRam extends Error {
  readonly free_bytes: number;
  readonly needed_bytes: number;
  constructor(free_bytes: number, needed_bytes: number) {
    super(
      `The memory needs ${needed_bytes} bytes of free RAM to start, and ${free_bytes} are free`,
    );
    this.free_bytes = free_bytes;
    this.needed_bytes = needed_bytes;
  }
}
/** After a start of the computer, the rest of the home takes its own part in this time. */
const HOME_LOAD_SECONDS = 60;
const HOME_BYTES = 1_000_000_000;

/** What the system can give without stopping a program. It waits when the home itself still loads. */
export async function free_ram(needed_bytes: number, signal: AbortSignal): Promise<number> {
  const free = await free_now();
  const loads_seconds = HOME_LOAD_SECONDS - process.uptime();
  if (free < needed_bytes || free >= needed_bytes + HOME_BYTES || loads_seconds <= 0) return free;
  await wait(loads_seconds * 1000, undefined, { signal });
  return free_now();
}
async function free_now(): Promise<number> {
  // `MemAvailable`, so files that Linux only keeps for speed count as free.
  if (process.platform !== 'darwin') return freemem();
  // On a Mac `freemem` leaves out all that macOS can take back at once. This is its own number.
  const { stdout } = await promisify(execFile)('/usr/sbin/sysctl', [
    '-n',
    'kern.memorystatus_level',
    'hw.memsize',
  ]);
  const [percent, total] = stdout.trim().split('\n').map(Number);
  return (percent! / 100) * total!;
}
