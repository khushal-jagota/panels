/** The one refresh of how much is left. The Usage page and the list of accounts both start it. */
import { accounts_on_machine } from '../../agent_accounts/index.ts';
import type { Database } from '../../core/database/index.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { HttpError } from '../../core/http/errors.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import { list_machines } from '../../machines/data.ts';
import { usage_covers_backend } from '../backend_state.ts';
import { read_account } from '../account_readings/index.ts';
import type { UsageRefreshPair } from '../backend_usage/refresh_run.ts';
import { learn_capabilities, refresh_backend_usage } from '../snapshot/routes.ts';
import type { UsageHttpRuntime } from './contracts.ts';

/** The first account and each added one that has usage to read on this machine. */
export function covered_accounts(sql: ReadSql, machine_id: string, backend_key: BackendInstanceId) {
  return accounts_on_machine(sql, machine_id, backend_key)
    .filter((account_id) => usage_covers_backend(sql, machine_id, backend_key, account_id))
    .map((account_id) => ({ machine_id, backend_key, account_id }));
}

/** On a new installation, nobody asked yet what a program can do on the machine. */
const is_unknown = (sql: ReadSql, machine_id: string, backend_key: BackendInstanceId) =>
  read_account(sql, { machine_id, backend_key, account_id: backend_key }).abilities === null;

/** Every machine, every account that Usage covers or that it knows nothing about yet. */
function members(runtime: UsageHttpRuntime, database: Database): UsageRefreshPair[] {
  const backends = runtime.allowance_refresh!.backends;
  return database.read((sql) =>
    list_machines(sql).flatMap(({ machine_id, is_home }) =>
      runtime.backend_ids.flatMap((backend_key) => {
        if (backends.machine_backends !== undefined)
          return backends.machine_backends(machine_id)?.available === true &&
            is_unknown(sql, machine_id, backend_key)
            ? accounts_on_machine(sql, machine_id, backend_key).map((account_id) => ({
                machine_id,
                backend_key,
                account_id,
              }))
            : covered_accounts(sql, machine_id, backend_key);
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
  const learning = new Map<string, Promise<void>>();
  /** One question for all accounts of a program on a machine. */
  const learn = (machine_id: string, backend_key: BackendInstanceId) => {
    const key = JSON.stringify([machine_id, backend_key]);
    const asked = learning.get(key) ?? learn_capabilities(backends, machine_id, backend_key);
    learning.set(key, asked);
    return asked;
  };
  return runtime
    .run(() =>
      state.usage_refresh.start(
        pairs,
        async ({ machine_id, backend_key: program, account_id }) => {
          const backend_key = program as BackendInstanceId;
          try {
            if (
              backends.machine_backends !== undefined &&
              database.read((sql) => is_unknown(sql, machine_id, backend_key))
            ) {
              await learn(machine_id, backend_key);
              const covered = (sql: ReadSql) =>
                usage_covers_backend(sql, machine_id, backend_key, account_id);
              if (!database.read(covered)) return;
            }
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
