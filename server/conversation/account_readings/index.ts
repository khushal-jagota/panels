import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { read_presence } from '../../executor/home_presence_store.ts';
import { account_is_removed } from '../../agent_accounts/index.ts';
import {
  snapshot_for_wire,
  decode_machine_snapshot,
  empty_machine_snapshot,
} from '../../executor/backend_snapshot.ts';
import type { BackendSnapshot, BackendCardRead } from '../snapshot/contracts.ts';
import type {
  BackendUsageAccount,
  BackendUsageResult,
  CachedBackendUsage,
  FailedBackendUsage,
} from '../backend_usage/contracts.ts';
import { decode_usage_windows } from '../backend_usage/machine.ts';

export interface AccountKey {
  machine_id: string;
  backend_key: string;
  account_id: string;
}

function parameters(key: AccountKey) {
  return [key.machine_id, key.backend_key, key.account_id];
}

type Abilities = { can_sign_in: boolean; reports_allowance_usage: boolean };
interface Row extends AccountKey {
  snapshot_json: string | null;
  read_at: string | null;
  refresh_failure_json: string | null;
  capabilities_json: string | null;
  usage_json: string | null;
}

function reading(key: AccountKey, row?: Row) {
  const snapshot = row?.snapshot_json ? decode_machine_snapshot(row.snapshot_json) : null;
  const identity = snapshot?.identity;
  const account = snapshot
    ? {
        account_label: identity?.account_label ?? null,
        account_detail: identity?.status === 'authenticated' ? identity.detail : null,
      }
    : null;
  const failure = row?.refresh_failure_json ? JSON.parse(row.refresh_failure_json) : null;
  const card: BackendCardRead = {
    read_at: row?.read_at ? new Date(row.read_at) : null,
    refresh_failure: failure
      ? { failed_at: new Date(failure.failed_at), reason: String(failure.reason) }
      : null,
  };
  const abilities: Abilities | null = row?.capabilities_json
    ? JSON.parse(row.capabilities_json)
    : null;
  const usage = row?.usage_json ? JSON.parse(row.usage_json) : null;
  const figures = read_figures(usage);
  const covered =
    (figures !== null && figures.windows.length > 0) ||
    (abilities?.reports_allowance_usage === true &&
      (!card.read_at || (snapshot?.installed === true && identity?.status !== 'unauthenticated')));
  return {
    machine_id: key.machine_id,
    backend_key: key.backend_key,
    account_id: key.account_id,
    snapshot,
    account,
    card,
    abilities,
    figures,
    failure: read_failure(usage),
    covered,
  };
}

export type AccountReading = ReturnType<typeof reading>;

/** What a program can do on a machine is the same for each account. It is asked for the first one. */
const ABILITIES = `COALESCE(capabilities_json,(SELECT f.capabilities_json FROM machine_backend_state f
 WHERE f.machine_id=k.machine_id AND f.backend_key=k.backend_key AND f.account_id=f.backend_key))
 AS capabilities_json`;

export function read_account(sql: ReadSql, key: AccountKey) {
  const row = sql.get<Row>(
    `SELECT snapshot_json,read_at,refresh_failure_json,${ABILITIES},usage_json
 FROM (SELECT ? AS machine_id, ? AS backend_key, ? AS account_id) k
 LEFT JOIN machine_backend_snapshots USING(machine_id,backend_key,account_id)
 LEFT JOIN machine_backend_state USING(machine_id,backend_key,account_id)`,
    parameters(key),
  );
  return {
    ...reading(key, row),
    source: capability_source(sql, key.machine_id, row?.snapshot_json),
  };
}

export function list_readings(sql: ReadSql, { program }: { program?: string } = {}) {
  return sql
    .all<Row>(
      `SELECT machine_id,backend_key,account_id,snapshot_json,read_at,refresh_failure_json,${ABILITIES},usage_json
 FROM (SELECT * FROM machine_backend_snapshots
 FULL JOIN machine_backend_state USING(machine_id,backend_key,account_id)) k
 ${program === undefined ? '' : 'WHERE backend_key=?'} ORDER BY machine_id,backend_key,account_id`,
      program === undefined ? [] : [program],
    )
    .map((row) => reading(row, row));
}

export function keep_card(
  tx: TransactionSql,
  key: AccountKey,
  answer: { snapshot: BackendSnapshot; read_at?: Date } | { reason: string; failed_at: Date },
) {
  // A read that started before the removal can end after it.
  if (account_is_removed(tx, key.account_id)) return;
  const ids = parameters(key);
  if ('snapshot' in answer) {
    const { snapshot, read_at = new Date() } = answer;
    if (snapshot.backend_key !== key.backend_key) throw new Error('Wrong program for account card');
    tx.run(
      `INSERT INTO machine_backend_snapshots(machine_id,backend_key,account_id,snapshot_json,read_at)
 VALUES (?,?,?,?,?) ON CONFLICT(machine_id,backend_key,account_id) DO UPDATE SET
 snapshot_json=excluded.snapshot_json,read_at=excluded.read_at,refresh_failure_json=NULL`,
      [...ids, JSON.stringify(snapshot_for_wire(snapshot)), read_at.toISOString()],
    );
  } else {
    const empty = empty_machine_snapshot(parse_backend_instance_id(key.backend_key), answer.reason);
    tx.run(
      `INSERT INTO machine_backend_snapshots(machine_id,backend_key,account_id,snapshot_json,refresh_failure_json)
 VALUES (?,?,?,?,?) ON CONFLICT(machine_id,backend_key,account_id) DO UPDATE SET refresh_failure_json=excluded.refresh_failure_json`,
      [...ids, JSON.stringify(snapshot_for_wire(empty)), JSON.stringify(answer)],
    );
  }
}

type Allowance = Omit<BackendUsageResult, 'backend_key'> & {
  account: BackendUsageAccount | undefined;
  failed_at?: Date;
};
export function keep_allowance(tx: TransactionSql, key: AccountKey, result: Allowance) {
  if (account_is_removed(tx, key.account_id)) return;
  const ids = parameters(key);
  const row = tx.get<{ usage_json: string | null }>(
    'SELECT usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=? AND account_id=?',
    ids,
  );
  const kept = row?.usage_json ? JSON.parse(row.usage_json) : {};
  let next;
  if (result.outcome === 'succeeded') {
    if (!result.observed_at) return;
    const label = result.account?.account_label;
    const same_login = !label || !kept.account_label || label === kept.account_label;
    // An answer without figures says nothing against the last ones of the same login.
    if (!result.windows.length && read_figures(kept)?.windows.length && same_login) {
      delete kept.failure;
      next = kept;
    } else next = { observed_at: result.observed_at, windows: result.windows, ...result.account };
  } else {
    if (result.outcome === 'unsupported') {
      if (!kept.failure) return;
      delete kept.failure;
      next = kept.observed_at ? kept : null;
    } else {
      const account_label =
        result.account === undefined
          ? (read_account(tx, key).account?.account_label ?? kept.account_label ?? null)
          : result.account.account_label;
      next = {
        ...kept,
        failure: {
          account_label,
          outcome: result.outcome,
          detail: result.detail,
          at: result.failed_at ?? new Date(),
        },
      };
    }
  }
  tx.run(
    `INSERT INTO machine_backend_state(machine_id,backend_key,account_id,usage_json) VALUES (?,?,?,?)
 ON CONFLICT(machine_id,backend_key,account_id) DO UPDATE SET usage_json=excluded.usage_json`,
    [...ids, next === null ? null : JSON.stringify(next)],
  );
}

export function keep_abilities(
  tx: TransactionSql,
  key: AccountKey,
  value: Abilities,
  source: string,
) {
  const current = read_account(tx, key);
  if (current.source !== source || account_is_removed(tx, key.account_id)) return false;
  tx.run(
    `INSERT INTO machine_backend_state(machine_id,backend_key,account_id,capabilities_json) VALUES (?,?,?,?)
 ON CONFLICT(machine_id,backend_key,account_id) DO UPDATE SET capabilities_json=excluded.capabilities_json WHERE capabilities_json IS NOT excluded.capabilities_json`,
    [...parameters(key), JSON.stringify(value)],
  );
  return true;
}

export function forget(tx: TransactionSql, scope: { machine_id: string } | { account_id: string }) {
  const [column, value]: [string, string] =
    'machine_id' in scope ? ['machine_id', scope.machine_id] : ['account_id', scope.account_id];
  for (const table of ['machine_backend_snapshots', 'machine_backend_state'])
    tx.run(`DELETE FROM ${table} WHERE ${column}=?`, [value]);
}
/** A reconnect or a new provider snapshot invalidates capability observations, not unrelated writes. */
function capability_source(sql: ReadSql, machine_id: string, saved: string | null | undefined) {
  const presence = read_presence(sql, machine_id);
  // Read health changes the picker body, but cannot change machine capabilities.
  const source = saved ? JSON.parse(saved) : null;
  if (source) {
    for (const field of [
      'login_good_at',
      'models_good_at',
      'login_failed',
      'models_failed',
      'version_failed',
      'advisory_failed',
      'advisory_pending',
      'discard_previous',
    ])
      delete source[field];
  }
  return JSON.stringify([
    presence?.executor_incarnation ?? null,
    presence?.continuous_since_ms ?? null,
    presence?.identity?.connection_generation ?? null,
    presence?.lease?.driver_kinds ?? [],
    source ? JSON.stringify(source) : null,
  ]);
}

type SavedUsage = Partial<BackendUsageAccount> & { observed_at?: string; windows?: unknown } & {
  failure?: {
    account_label?: string | null;
    outcome: FailedBackendUsage['outcome'];
    at: string;
    detail: string | null;
  };
};
function read_figures(value: SavedUsage | null): CachedBackendUsage | null {
  if (!value?.observed_at) return null;
  const windows = decode_usage_windows(value.windows);
  // An observation saved in an older shape counts as none until the next refresh.
  if (windows === null) return null;
  return {
    observed_at: new Date(value.observed_at),
    windows,
    // An observation saved before it carried its account names none.
    account_label: typeof value.account_label === 'string' ? value.account_label : null,
    account_detail: typeof value.account_detail === 'string' ? value.account_detail : null,
  };
}
function read_failure(value: SavedUsage | null): FailedBackendUsage | null {
  if (!value) return null;
  const failure = value?.failure;
  if (
    !failure ||
    !['unavailable', 'unauthenticated', 'failed'].includes(failure.outcome) ||
    !Number.isFinite(Date.parse(failure.at))
  )
    return null;
  // Older failures only have the account saved with the figures.
  const label = failure.account_label === undefined ? value.account_label : failure.account_label;
  return {
    account_label: typeof label === 'string' ? label : null,
    outcome: failure.outcome,
    detail: typeof failure.detail === 'string' ? failure.detail : null,
    failed_at: new Date(failure.at),
  };
}
