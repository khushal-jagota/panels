import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { dirname, join } from 'node:path';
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

/**
 * What the system can give without stopping a program. While the home itself still loads, only a lot of
 * room counts at once: until then the number is too high or, for a moment, too low.
 */
export async function free_ram(needed_bytes: number, signal: AbortSignal): Promise<number> {
  const free = await free_now();
  const loads_seconds = HOME_LOAD_SECONDS - process.uptime();
  if (free >= needed_bytes + HOME_BYTES || loads_seconds <= 0) return free;
  await wait(loads_seconds * 1000, undefined, { signal });
  return free_now();
}
async function free_now(): Promise<number> {
  // `MemAvailable`, so files that Linux only keeps for speed count as free.
  if (process.platform !== 'darwin') return Math.min(freemem(), await free_below_limits());
  // On a Mac `freemem` leaves out all that macOS can take back at once. This is its own number.
  const { stdout } = await promisify(execFile)('/usr/sbin/sysctl', [
    '-n',
    'kern.memorystatus_level',
    'hw.memsize',
  ]);
  const [percent, total] = stdout.trim().split('\n').map(Number);
  return (percent! / 100) * total!;
}
const CGROUPS = '/sys/fs/cgroup';
/** A container or a service can have a limit below the RAM of the computer, and so can each group around it. */
async function free_below_limits(): Promise<number> {
  const groups = await readFile('/proc/self/cgroup', 'utf8').catch(() => '');
  let least = Infinity;
  // In a container the own path can be missing here. Then the root has the limit of the container.
  for (let at = join(CGROUPS, groups.match(/^0::(.*)$/m)?.[1] ?? ''); at.startsWith(CGROUPS);) {
    const read = (name: string) => readFile(join(at, name), 'utf8').catch(() => '');
    const [max, high, used, uses] = await Promise.all(
      ['memory.max', 'memory.high', 'memory.current', 'memory.stat'].map(read),
    );
    const limits = [max!, high!].map(Number.parseFloat).filter(Number.isFinite);
    // Files that Linux only keeps for speed count as used here, but Linux gives them back.
    const files = [...uses!.matchAll(/^(?:in)?active_file (\d+)$/gm)].map(([, bytes]) =>
      Number(bytes),
    );
    const kept = files.reduce((sum, bytes) => sum + bytes, 0);
    least = Math.min(least, ...limits.map((limit) => limit - Number(used) + kept));
    at = dirname(at);
  }
  return Math.max(0, least);
}
