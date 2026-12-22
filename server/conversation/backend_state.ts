/** Durable decorations of backend cards share the existing database write door. */
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import { model_name } from './logic/model_name.ts';
import type { BackendModel, BackendSnapshotSource } from './snapshot/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { snapshot_for_wire } from '../executor/backend_snapshot.ts';
import { decode_machine_snapshot, empty_machine_snapshot } from '../executor/catalog_relay.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import type { BackendCardRead, BackendSnapshot } from './snapshot/contracts.ts';
import type {
  BackendUsageAccount,
  BackendUsageResult,
  CachedBackendUsage,
  FailedBackendUsage,
} from './backend_usage/contracts.ts';
import { decode_usage_windows } from './backend_usage/machine.ts';
import { read_machine_usage_account, type UsageAccount } from './backend_usage/accounts.ts';
import { UsageRefreshRun, type UsageRefreshView } from './backend_usage/refresh_run.ts';
export class BackendStateStore {
  private readonly database: Database;
  private readonly capability_sources = new Map<string, string>();
  /** The one usage refresh of this server. */
  readonly usage_refresh = new UsageRefreshRun();
  constructor(database: Database) {
    this.database = database;
    database.read((sql) => {
      for (const row of sql.all<{ machine_id: string; backend_key: string }>(
        'SELECT machine_id,backend_key FROM machine_backend_state WHERE capabilities_json IS NOT NULL',
      ))
        this.capability_sources.set(
          JSON.stringify([row.machine_id, row.backend_key]),
          capability_source(sql, row.machine_id, row.backend_key),
        );
    });
  }
  read_usage(
    backend_key: BackendInstanceId,
    machine_id = HOME_MACHINE_ID,
  ): CachedBackendUsage | null {
    return this.database.read((sql) => backend_card_state(sql).read_usage(backend_key, machine_id));
  }
  /** The account this machine's backend signs in to, with its figures and refresh state. */
  read_account_usage(
    backend_key: BackendInstanceId,
    machine_id = HOME_MACHINE_ID,
  ): UsageAccount | null {
    return this.database.read((sql) =>
      backend_card_state(sql, this.usage_refresh.view()).read_account_usage(
        backend_key,
        machine_id,
      ),
    );
  }
  read_card(backend_key: BackendInstanceId, machine_id = HOME_MACHINE_ID): BackendCardRead {
    return this.database.read((sql) => read_backend_card(sql, machine_id, backend_key));
  }

  read_machine_capabilities(
    machine_id: string,
    backend_key: BackendInstanceId,
  ): { can_sign_in: boolean; reports_allowance_usage: boolean } | null {
    const row = this.database.read((sql) =>
      sql.get<{ capabilities_json: string | null }>(
        'SELECT capabilities_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine_id, backend_key],
      ),
    );
    return row?.capabilities_json ? JSON.parse(row.capabilities_json) : null;
  }
  capability_source(machine_id: string, backend_key: BackendInstanceId): string {
    return this.database.read((sql) => capability_source(sql, machine_id, backend_key));
  }
  capabilities_current(
    machine_id: string,
    backend_key: BackendInstanceId,
    source: string,
  ): boolean {
    return this.capability_sources.get(JSON.stringify([machine_id, backend_key])) === source;
  }
  keep_machine_capabilities(
    machine_id: string,
    backend_key: BackendInstanceId,
    value: { can_sign_in: boolean; reports_allowance_usage: boolean },
    source = this.capability_source(machine_id, backend_key),
  ): boolean {
    const existing = this.read_machine_capabilities(machine_id, backend_key);
    if (
      existing !== null &&
      existing.can_sign_in === value.can_sign_in &&
      existing.reports_allowance_usage === value.reports_allowance_usage
    ) {
      if (this.capability_source(machine_id, backend_key) !== source) return false;
      this.capability_sources.set(JSON.stringify([machine_id, backend_key]), source);
      return true;
    }
    const kept = this.database.write((tx) => {
      if (capability_source(tx, machine_id, backend_key) !== source) return false;
      tx.run(
        'INSERT INTO machine_backend_state(machine_id,backend_key,capabilities_json) VALUES (?,?,?) ON CONFLICT(machine_id,backend_key) DO UPDATE SET capabilities_json=excluded.capabilities_json WHERE capabilities_json IS NOT excluded.capabilities_json',
        [machine_id, backend_key, JSON.stringify(value)],
      );
      return true;
    });
    if (kept) this.capability_sources.set(JSON.stringify([machine_id, backend_key]), source);
    return kept;
  }
  /**
   * Each machine keeps its own last observation, the home machine included, with the account it
   * was read for. A later sign-in to another account cannot relabel an older observation.
   */
  keep_successful_usage(
    result: BackendUsageResult,
    machine_id = HOME_MACHINE_ID,
    account: BackendUsageAccount = { account_label: null, account_detail: null },
  ): void {
    if (result.outcome !== 'succeeded' || result.observed_at === null)
      throw new Error('only a successful observed usage result can be kept');
    this.database.write((tx) => {
      tx.run(
        'INSERT INTO machine_backend_state(machine_id,backend_key,usage_json) VALUES (?,?,?) ON CONFLICT(machine_id,backend_key) DO UPDATE SET usage_json=excluded.usage_json',
        [
          machine_id,
          result.backend_key,
          JSON.stringify({ observed_at: result.observed_at, windows: result.windows, ...account }),
        ],
      );
    });
  }
  /**
   * Keep the latest refresh that did not succeed beside the last good figures, which stay as they
   * are. The next success replaces the whole row and so clears the failure.
   */
  keep_failed_usage(
    result: BackendUsageResult,
    machine_id = HOME_MACHINE_ID,
    failed_at = new Date(),
    account?: BackendUsageAccount,
  ): void {
    if (result.outcome === 'succeeded')
      throw new Error('a successful usage result is not a failure');
    this.database.write((tx) => {
      const row = tx.get<{ usage_json: string | null }>(
        'SELECT usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine_id, result.backend_key],
      );
      const kept = row?.usage_json ? JSON.parse(row.usage_json) : {};
      // An unavailable machine or a thrown refresh can supply no fresh card.
      const account_label =
        account === undefined
          ? (read_card_account(tx, machine_id, result.backend_key)?.account_label ??
            kept.account_label ??
            null)
          : account.account_label;
      const failure = {
        account_label,
        outcome: result.outcome,
        detail: result.detail,
        at: failed_at,
      };
      tx.run(
        'INSERT INTO machine_backend_state(machine_id,backend_key,usage_json) VALUES (?,?,?) ON CONFLICT(machine_id,backend_key) DO UPDATE SET usage_json=excluded.usage_json',
        [machine_id, result.backend_key, JSON.stringify({ ...kept, failure })],
      );
    });
  }
  /** Both refresh routes save a result through here, so a failure is never dropped. */
  keep_usage_result(
    result: BackendUsageResult,
    machine_id = HOME_MACHINE_ID,
    account?: BackendUsageAccount,
  ): void {
    if (result.outcome !== 'succeeded')
      this.keep_failed_usage(result, machine_id, undefined, account);
    else if (result.observed_at !== null) this.keep_successful_usage(result, machine_id, account);
  }
  read_failed_usage(
    backend_key: BackendInstanceId,
    machine_id = HOME_MACHINE_ID,
  ): FailedBackendUsage | null {
    return this.database.read((sql) =>
      backend_card_state(sql).read_failed_usage(backend_key, machine_id),
    );
  }
  read_disabled_models(backend_key: BackendInstanceId): ReadonlySet<string> {
    return this.database.read((sql) => disabled_models(sql, backend_key));
  }
  model_is_enabled(backend_key: BackendInstanceId, model_id: string): boolean {
    return this.database.read((sql) => model_is_enabled(sql, backend_key, model_id));
  }
  /** The model is checked against the list of the machine that runs the conversation. */
  delivery_model_refusal(
    backend_key: BackendInstanceId,
    model_id: string,
    conversation_id: string,
  ): string | null {
    return this.database.read((sql) =>
      model_refusal(
        sql,
        backend_key,
        model_id,
        conversation_machine_id(sql, conversation_id) ?? HOME_MACHINE_ID,
        { conversation_id },
      ),
    );
  }
  keep_vps_model_list(snapshot: BackendSnapshot): void {
    this.database.write((tx) => save_machine_model_list(tx, HOME_MACHINE_ID, snapshot));
  }
  write_model_enablement(
    backend_key: BackendInstanceId,
    model: BackendModel,
    enabled: boolean,
  ): void {
    this.database.write((tx) => {
      // Enabling the menu choice must also undo an older switch-off by exact ID.
      for (const id of enabled ? model_ids(model) : [model.model_id])
        write_model_enablement(tx, backend_key, id, enabled);
    });
  }
}
export function model_is_enabled(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
): boolean {
  const row = sql.get<{ enabled: number }>(
    'SELECT enabled FROM backend_model_enablement WHERE backend_key=? AND model_id=?',
    [backend_key, model_id],
  );
  return row === undefined || Boolean(row.enabled);
}
export function disabled_models(sql: ReadSql, backend_key: BackendInstanceId): ReadonlySet<string> {
  return new Set(
    sql
      .all<{ model_id: string }>(
        'SELECT model_id FROM backend_model_enablement WHERE backend_key=? AND enabled=0',
        [backend_key],
      )
      .map((row) => row.model_id),
  );
}
/** Persist one machine's list and retire switch-offs only with complete lists everywhere. */
export function save_machine_model_list(
  tx: TransactionSql,
  machine: string,
  snapshot: BackendSnapshot,
  read_at = new Date(),
): void {
  // Each save is the machine's answer, so it records the read time and clears a failure.
  tx.run(
    'INSERT INTO machine_backend_snapshots (machine_id,backend_key,snapshot_json,read_at,refresh_failure_json) ' +
      'VALUES (?,?,?,?,NULL) ON CONFLICT(machine_id,backend_key) DO UPDATE SET ' +
      'snapshot_json=excluded.snapshot_json,read_at=excluded.read_at,refresh_failure_json=NULL',
    [
      machine,
      snapshot.backend_key,
      JSON.stringify(snapshot_for_wire(snapshot)),
      read_at.toISOString(),
    ],
  );
  // The menu can omit a valid saved choice. Keep its explicit switch-off.
  if (!snapshot.models_complete || built_in_driver_of(snapshot.backend_key)?.resolves_saved_models)
    return;
  const offered = new Set<string>();
  for (const { machine_id } of tx.all<{ machine_id: string }>('SELECT machine_id FROM machines')) {
    const listed = offered_model_ids(tx, machine_id, snapshot.backend_key);
    if (listed === null) return;
    for (const model of listed) offered.add(model);
  }
  for (const row of tx.all<{ model_id: string }>(
    'SELECT model_id FROM backend_model_enablement WHERE backend_key=?',
    [snapshot.backend_key],
  )) {
    if (!offered.has(row.model_id))
      tx.run('DELETE FROM backend_model_enablement WHERE backend_key=? AND model_id=?', [
        snapshot.backend_key,
        row.model_id,
      ]);
  }
}
/**
 * A read that the machine did not answer keeps the last card and marks it. With no card yet, it
 * keeps an empty one with the mark and no read time, so an agent that hangs is asked once a window.
 */
export function keep_backend_card_failure(
  tx: TransactionSql,
  machine: string,
  backend_key: BackendInstanceId,
  reason: string,
  failed_at = new Date(),
): void {
  tx.run(
    'INSERT INTO machine_backend_snapshots (machine_id,backend_key,snapshot_json,refresh_failure_json) ' +
      'VALUES (?,?,?,?) ON CONFLICT(machine_id,backend_key) DO UPDATE SET ' +
      'refresh_failure_json=excluded.refresh_failure_json',
    [
      machine,
      backend_key,
      JSON.stringify(snapshot_for_wire(empty_machine_snapshot(backend_key, reason))),
      JSON.stringify({ failed_at: failed_at.toISOString(), reason }),
    ],
  );
}
export function read_backend_card(
  sql: ReadSql,
  machine: string,
  backend_key: BackendInstanceId,
): BackendCardRead {
  const row = sql.get<{ read_at: string | null; refresh_failure_json: string | null }>(
    'SELECT read_at,refresh_failure_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
    [machine, backend_key],
  );
  const failure = row?.refresh_failure_json ? JSON.parse(row.refresh_failure_json) : null;
  return {
    read_at: row?.read_at ? new Date(row.read_at) : null,
    refresh_failure: failure
      ? { failed_at: new Date(failure.failed_at), reason: String(failure.reason) }
      : null,
  };
}
/**
 * The account a machine's card names now: the one source of a backend's account on every
 * screen. Null when the machine has no card. The detail is a plan line only for a confirmed
 * sign-in. Otherwise it is a warning, not a plan.
 */
export function read_card_account(
  sql: ReadSql,
  machine: string,
  backend_key: BackendInstanceId,
): BackendUsageAccount | null {
  const row = sql.get<{ snapshot_json: string }>(
    'SELECT snapshot_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
    [machine, backend_key],
  );
  if (!row) return null;
  const identity = decode_machine_snapshot(row.snapshot_json).identity;
  return {
    account_label: identity?.account_label ?? null,
    account_detail: identity?.status === 'authenticated' ? identity.detail : null,
  };
}
/**
 * Whether Usage covers one machine's backend: it reports usage there and the owner uses it.
 * Saved figures prove both. Without figures, the machine must say that the backend reports
 * usage, and its card must not say that the backend is not installed or signed out. An empty card
 * that only holds a failed first read says neither.
 */
export function usage_covers_backend(
  sql: ReadSql,
  machine: string,
  backend_key: BackendInstanceId,
): boolean {
  if (backend_card_state(sql).read_usage(backend_key, machine) !== null) return true;
  const row = sql.get<{ capabilities_json: string | null; snapshot_json: string | null }>(
    'SELECT state.capabilities_json,card.snapshot_json FROM machine_backend_state state LEFT JOIN machine_backend_snapshots card ON card.machine_id=state.machine_id AND card.backend_key=state.backend_key AND card.read_at IS NOT NULL WHERE state.machine_id=? AND state.backend_key=?',
    [machine, backend_key],
  );
  if (!row?.capabilities_json || !JSON.parse(row.capabilities_json).reports_allowance_usage)
    return false;
  if (row.snapshot_json === null) return true;
  const card = decode_machine_snapshot(row.snapshot_json);
  return card.installed && card.identity?.status !== 'unauthenticated';
}
function stored_catalog(
  sql: ReadSql,
  machine: string,
  backend_key: BackendInstanceId,
): BackendSnapshot | null {
  const row = sql.get<{ snapshot_json: string }>(
    'SELECT snapshot_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
    [machine, backend_key],
  );
  if (!row) return null;
  const snapshot = JSON.parse(row.snapshot_json) as BackendSnapshot;
  return snapshot;
}
/** The tool is installed on the machine, and nothing says that its account is signed out. */
export function backend_is_ready(
  sql: ReadSql,
  machine: string,
  backend: BackendInstanceId,
): boolean {
  const card = stored_catalog(sql, machine, backend);
  return card !== null && card.installed && card.identity?.status !== 'unauthenticated';
}
export function model_ids(model: BackendModel): string[] {
  return model.resolved_model_id && model.resolved_model_id !== model.model_id
    ? [model.model_id, model.resolved_model_id]
    : [model.model_id];
}
export function offered_model_ids(
  sql: ReadSql,
  machine: string,
  backend: BackendInstanceId,
): readonly string[] | null {
  const snapshot = stored_catalog(sql, machine, backend);
  return snapshot?.models_complete && snapshot.available_models?.length
    ? snapshot.available_models.flatMap(model_ids)
    : null;
}
export function default_model_refusal(
  sql: ReadSql,
  backend: BackendInstanceId,
  conversation_id: string,
  ids: readonly string[] | undefined,
): string | null {
  if (!ids?.length)
    return disabled_models(sql, backend).size
      ? 'The tool did not identify its default. Choose an enabled model.'
      : null;
  const machine = conversation_machine_id(sql, conversation_id) ?? HOME_MACHINE_ID;
  for (const id of ids) {
    const reason = model_refusal(sql, backend, id, machine, 'launch');
    if (reason) return reason;
  }
  return null;
}
type ModelCheck = 'pick' | 'saved' | 'launch';
export function model_refusal(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
  check: ModelCheck | { conversation_id: string } = 'pick',
): string | null {
  const snapshot = stored_catalog(sql, machine, backend_key);
  const target = model_id || snapshot?.default_model_id;
  if (!target) return null;
  const disabled = disabled_models(sql, backend_key);
  const models = snapshot?.available_models ?? [];
  const matches = models.filter((m) => model_ids(m).includes(target));
  if (disabled.has(target) || matches.some((m) => model_ids(m).some((id) => disabled.has(id))))
    return (
      'Model "' +
      model_name(target, matches[0]?.display_name) +
      '" is disabled. Choose an enabled model.'
    );
  if (!snapshot?.models_complete || !models.length || matches.length) return null;
  // The tool decides whether an unlisted model works at launch. Delivery checks the
  // same model again before the first prompt, and later lists can retire it.
  if (check === 'launch') return null;
  const resolves_saved = built_in_driver_of(backend_key)?.resolves_saved_models;
  if (check === 'saved' && resolves_saved) return null;
  if (typeof check === 'object') {
    const current = sql.get<{ created_at: number }>(
      'SELECT created_at FROM conversations WHERE conversation_id=? AND model=?',
      [check.conversation_id, target],
    );
    if (current) {
      if (resolves_saved) return null;
      const { read_at } = read_backend_card(sql, machine, backend_key);
      if (read_at && Math.floor(read_at.getTime() / 1000) <= current.created_at) return null;
      if (
        !sql.get(
          "SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='prompt' LIMIT 1",
          [check.conversation_id],
        )
      )
        return null;
    }
  }
  const choices = models
    .filter((m) => !model_ids(m).some((id) => disabled.has(id)))
    .map((m) => model_name(m.model_id, m.display_name));
  return (
    'Model "' +
    model_name(target) +
    '" is not offered by ' +
    backend_key +
    ' on ' +
    machine_name(sql, machine) +
    '. Choose one of: ' +
    choices.join(', ') +
    '.'
  );
}
/** Machine reads are asynchronous. Finish discovery before the transaction checks the choice. */
type CatalogSource = (machine: string) => BackendSnapshotSource | null;
const sources = new WeakMap<Database, CatalogSource>();
export function bind_model_source(database: Database, source: CatalogSource): void {
  sources.set(database, source);
}
export async function discover_model(
  database: Database,
  machine: string,
  backend: BackendInstanceId,
  model: string,
): Promise<string> {
  const previous = database.read((sql) => stored_catalog(sql, machine, backend));
  const source = sources.get(database)?.(machine);
  const match = previous?.available_models?.find((m) => model_ids(m).includes(model));
  // The target of a menu choice (and the default itself) can change on upgrade.
  const refresh = !model || !match || model_ids(match).length > 1;
  const card =
    source && refresh
      ? await source.snapshot(backend, {
          refresh: true,
          discover_update_advisory: false,
        })
      : previous;
  return model || default_choice(card);
}
export function stored_default_model(
  sql: ReadSql,
  machine: string,
  backend: BackendInstanceId,
): string {
  return default_choice(stored_catalog(sql, machine, backend));
}
function default_choice(card: BackendSnapshot | null): string {
  const selected = card?.default_model_id;
  return (
    card?.available_models.find((entry) => selected && model_ids(entry).includes(selected))
      ?.model_id ??
    selected ??
    ''
  );
}
function machine_name(sql: ReadSql, machine_id: string): string {
  const row = sql.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [
    machine_id,
  ]);
  if (!row) throw new PlannerError('validation', 'Unknown machine destination', { machine_id });
  return row.name;
}
export function require_usable_model(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
  check: ModelCheck = 'pick',
): void {
  const refusal = model_refusal(sql, backend_key, model_id, machine, check);
  if (refusal !== null)
    throw new PlannerError('validation', refusal, {
      employee_backend: backend_key,
      employee_launch_model: model_id,
    });
}
export function write_model_enablement(
  tx: TransactionSql,
  backend_key: BackendInstanceId,
  model_id: string,
  enabled: boolean,
): void {
  tx.run(
    'INSERT INTO backend_model_enablement(backend_key,model_id,enabled) VALUES (?,?,?) ' +
      'ON CONFLICT(backend_key,model_id) DO UPDATE SET enabled=excluded.enabled',
    [backend_key, model_id, Number(enabled)],
  );
}

/** A reconnect or a new provider snapshot invalidates capability observations, not unrelated writes. */
export function capability_source(sql: ReadSql, machine_id: string, backend_key: string): string {
  const presence = read_presence(sql, machine_id);
  return JSON.stringify([
    presence?.executor_incarnation ?? null,
    presence?.continuous_since_ms ?? null,
    presence?.identity?.connection_generation ?? null,
    presence?.lease?.driver_kinds ?? [],
    sql.get<{ snapshot_json: string }>(
      'SELECT snapshot_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
      [machine_id, backend_key],
    )?.snapshot_json ?? null,
  ]);
}
export function backend_card_state(sql: ReadSql, usage_refresh: UsageRefreshView | null = null) {
  return {
    read_account_usage: (backend_key: BackendInstanceId, machine_id = HOME_MACHINE_ID) =>
      read_machine_usage_account(sql, usage_refresh, machine_id, backend_key),
    read_usage(
      backend_key: BackendInstanceId,
      machine_id = HOME_MACHINE_ID,
    ): CachedBackendUsage | null {
      const row = sql.get<{ usage_json: string | null }>(
        'SELECT usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine_id, backend_key],
      );
      if (!row?.usage_json) return null;
      const value = JSON.parse(row.usage_json);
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
    },
    read_failed_usage(
      backend_key: BackendInstanceId,
      machine_id = HOME_MACHINE_ID,
    ): FailedBackendUsage | null {
      const row = sql.get<{ usage_json: string | null }>(
        'SELECT usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine_id, backend_key],
      );
      const value = row?.usage_json ? JSON.parse(row.usage_json) : null;
      const failure = value?.failure;
      if (
        !failure ||
        !['unavailable', 'unauthenticated', 'failed'].includes(failure.outcome) ||
        !Number.isFinite(Date.parse(failure.at))
      )
        return null;
      // Older failures only have the account saved with the figures.
      const label =
        failure.account_label === undefined ? value.account_label : failure.account_label;
      return {
        account_label: typeof label === 'string' ? label : null,
        outcome: failure.outcome,
        detail: typeof failure.detail === 'string' ? failure.detail : null,
        failed_at: new Date(failure.at),
      };
    },
    read_disabled_models: (backend_key: BackendInstanceId) => disabled_models(sql, backend_key),
    read_card: (backend_key: BackendInstanceId, machine_id = HOME_MACHINE_ID) =>
      read_backend_card(sql, machine_id, backend_key),
  };
}
