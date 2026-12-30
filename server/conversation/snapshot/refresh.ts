import type { BackendHttpRuntime, BackendSnapshot } from './contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { BackendRequest } from '../../executor/wire.generated.ts';
import { accounts_on_machine } from '../../agent_accounts/index.ts';
import { is_shutdown_business_cancellation } from '../shutdown.ts';
import { is_record as object } from '../../core/records.ts';

/** Asks a machine again for each added account, and never fails: a card that it cannot read stays. */
export async function reread_added_accounts(
  runtime: BackendHttpRuntime,
  machine_id: string,
  backend_ids: readonly BackendInstanceId[],
  then: (snapshot: BackendSnapshot, account_id: string) => Promise<unknown> = async () => {},
  after_change = false,
): Promise<void> {
  const source = runtime.machine_catalog(machine_id);
  if (runtime.machine_backends === undefined || source === null) return;
  const added = runtime.database.read((sql) =>
    backend_ids.flatMap((backend_key) =>
      accounts_on_machine(sql, machine_id, backend_key)
        .filter((account_id) => account_id !== backend_key)
        .map((account_id) => ({ backend_key, account_id })),
    ),
  );
  await Promise.all(
    added.map(async ({ backend_key, account_id }) => {
      try {
        const options = { refresh: true, account_id, after_change };
        await then(await source.snapshot(backend_key, options), account_id);
      } catch (error) {
        if (!is_shutdown_business_cancellation(error))
          console.warn(`Could not read the ${backend_key} account ${account_id} again`, error);
      }
    }),
  );
}
export async function refresh_changed_provider(
  runtime: BackendHttpRuntime,
  machine_id: string,
  request: Pick<BackendRequest, 'backend_key' | 'account_id' | 'operation'>,
  result: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<void> {
  if (result.outcome === 'queued') return;
  const session = result.sign_in;
  const confirmed = object(session) && session.state === 'confirmed';
  const program_changed = ['update_backend', 'install_backend'].includes(request.operation);
  if (confirmed || program_changed || request.operation === 'sign_out') {
    const backend_key = request.backend_key as BackendInstanceId;
    await runtime.machine_catalog(machine_id)?.snapshot(backend_key, {
      refresh: true,
      after_change: true,
      account_id: request.account_id ?? backend_key,
      ...(request.operation === 'sign_out' ? { signed_out: true } : {}),
      signal,
    });
    if (program_changed)
      void reread_added_accounts(runtime, machine_id, [backend_key], undefined, true);
  }
}
