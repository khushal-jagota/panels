import { ONCE_ATTEMPTS } from '../configuration.ts';
import type { Timing } from '../../schedules/contracts.ts';
import type { ServiceReads, WatchReads } from '../contracts.ts';

/** All looks of one minute can fall together, and each script looks one time a minute at most. */
export function service_reads(
  scripts: readonly { every_seconds: number; timing?: Timing | null; reads: WatchReads }[],
): ServiceReads[] {
  const services = new Map<string, ServiceReads>();
  for (const { every_seconds, timing, reads } of scripts) {
    const seen = new Set<string>();
    for (const { service, name, count } of Object.values(reads)) {
      const total = services.get(service) ?? {
        service,
        name,
        scripts: 0,
        per_minute: 0,
        per_hour: 0,
      };
      total.per_minute += count;
      total.per_hour +=
        count *
        (timing
          ? 'once' in timing.repeat
            ? ONCE_ATTEMPTS
            : Math.min(60, timing.times.length)
          : Math.ceil(3600 / every_seconds));
      if (!seen.has(service)) total.scripts++;
      seen.add(service);
      services.set(service, total);
    }
  }
  return [...services.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export function most_reads(before: WatchReads, now: WatchReads): WatchReads {
  const most = { ...before };
  for (const [account, read] of Object.entries(now))
    if (read.count >= (most[account]?.count ?? 0)) most[account] = read;
  return most;
}
