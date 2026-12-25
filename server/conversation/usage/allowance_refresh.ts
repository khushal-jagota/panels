/** The one refresh of how much is left. The Usage page and the list of accounts both start it. */
import { list_accounts } from '../../agent_accounts/index.ts';
import type { Database } from '../../core/database/index.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { HttpError } from '../../core/http/errors.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import { list_machines } from '../../machines/data.ts';
import { usage_covers_backend } from '../backend_state.ts';
import type { UsageRefreshPair } from '../backend_usage/refresh_run.ts';
import { refresh_backend_usage } from '../snapshot/routes.ts';
import type { UsageHttpRuntime } from './contracts.ts';

/** The first account and each added one that has usage to read on this machine. */
export function covered_accounts(sql: ReadSql, machine_id: string, backend_key: BackendInstanceId) {
  const accounts = new Set<string>([
    backend_key,
    ...list_accounts(sql, backend_key).map((account) => account.account_id),
  ]);
  return [...accounts]
    .filter((account_id) => usage_covers_backend(sql, machine_id, backend_key, account_id))
    .map((account_id) => ({ machine_id, backend_key, account_id }));
}

/** Every machine, every account that Usage covers. */
function members(runtime: UsageHttpRuntime, database: Database): UsageRefreshPair[] {
  const backends = runtime.allowance_refresh!.backends;
  return database.read((sql) =>
    list_machines(sql).flatMap(({ machine_id, is_home }) =>
      runtime.backend_ids.flatMap((backend_key) => {
        if (backends.machine_backends !== undefined)
          return covered_accounts(sql, machine_id, backend_key);
        return is_home && backends.reports_allowance_usage(backend_key)
          ? [{ machine_id, backend_key, account_id: backend_key }]
          : [];
      }),
    ),
  );
}
/**
 * Starts the run, or joins the one under way. The promise resolves when the run ends, and never
 * rejects. Shutdown waits for the run.
 */
export function start_allowance_refresh(
  runtime: UsageHttpRuntime,
  database: Database,
): Promise<void> {
  const state = runtime.backend_state;
  const backends = runtime.allowance_refresh?.backends;
  if (!runtime.conversation_runtime_available || backends === undefined || state === null)
    throw new HttpError(503, 'the conversation system is unavailable');
  const pairs = members(runtime, database);
  return runtime
    .run(() =>
      state.usage_refresh.start(
        pairs,
        async ({ machine_id, backend_key: program, account_id }) => {
          const backend_key = program as BackendInstanceId;
          try {
            await refresh_backend_usage(backends, machine_id, backend_key, account_id);
          } catch (error) {
            // A refresh that throws read nothing. Keep it as a failure, so no screen calls it new.
            state.keep_failed_usage(
              {
                backend_key,
                outcome: 'failed',
                detail: error instanceof Error ? error.message : String(error),
                observed_at: null,
                windows: [],
              },
              machine_id,
              undefined,
              undefined,
              account_id,
            );
            throw error;
          }
        },
        () => runtime.announce(),
      ),
    )
    .catch((error: unknown) => console.error('usage refresh run failed', error));
}
