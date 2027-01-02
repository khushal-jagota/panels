import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { built_in_driver_of, KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { is_marked as uses_home_sign_ins } from '../agent_sign_ins/data.ts';
import { read_presence } from './home_presence_store.ts';

export function machine_driver_kinds(sql: ReadSql, machine_id: string): ReadonlySet<string> {
  return new Set(read_presence(sql, machine_id)?.lease?.driver_kinds ?? []);
}

/**
 * Older machine code ignores the name of an account and uses the machine's own login. A cloud
 * computer has no login of its own, only the sign-ins that the home gives it.
 */
export function machine_takes_accounts(sql: ReadSql, machine_id: string): boolean {
  const lease = read_presence(sql, machine_id)?.lease;
  return (
    lease?.agent_accounts === true &&
    (!uses_home_sign_ins(sql, machine_id) || lease.cloud_accounts === true)
  );
}
export function machine_can_run(
  driver_kinds: ReadonlySet<string>,
  backend_key: BackendInstanceId,
): boolean {
  const driver_kind = built_in_driver_of(backend_key)?.driver_kind;
  return driver_kind !== undefined && driver_kinds.has(driver_kind);
}

export function machine_backend_ids(
  driver_kinds: ReadonlySet<string>,
): readonly BackendInstanceId[] {
  return KNOWN_BACKEND_INSTANCE_IDS.filter((id) => machine_can_run(driver_kinds, id));
}
