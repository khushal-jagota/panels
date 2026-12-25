/** An agent must not take an old figure for a new one, so a list of accounts refreshes first. */
import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '../core/database/index.ts';
import { list_readings } from '../conversation/account_readings/index.ts';
import { list_machines } from '../machines/data.ts';
import { start_allowance_refresh } from '../conversation/usage/allowance_refresh.ts';
import type { UsageHttpRuntime } from '../conversation/usage/contracts.ts';

const OLD_AFTER_MS = 5 * 60_000;
const WAIT_MS = 15_000;

function has_old_figures(database: Database, now: number): boolean {
  return database.read((sql) => {
    const machines = new Set(list_machines(sql).map(({ machine_id }) => machine_id));
    return list_readings(sql).some(
      ({ machine_id, covered, figures }) =>
        covered &&
        machines.has(machine_id) &&
        (figures === null || now - figures.observed_at.getTime() > OLD_AFTER_MS),
    );
  });
}
/** Waits for the refresh for at most 15 seconds. The run continues after that. */
export async function refresh_old_figures(
  runtime: UsageHttpRuntime,
  database: Database,
  now: number,
): Promise<void> {
  if (!has_old_figures(database, now)) return;
  const stop = new AbortController();
  await Promise.race([
    start_allowance_refresh(runtime, database),
    delay(WAIT_MS, undefined, { signal: stop.signal }).catch(() => {}),
  ]);
  stop.abort();
}
