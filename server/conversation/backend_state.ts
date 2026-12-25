import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { SelectionChange } from './logic/run_choice.ts';
import { model_name } from './logic/model_name.ts';
import { newest_of_same_line } from './logic/model_line.ts';
import type { BackendModel, BackendSnapshotSource } from './snapshot/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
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
import {
  UsageRefreshRun,
  usage_refresh_pair_key,
  type UsageRefreshView,
} from './backend_usage/refresh_run.ts';
export class BackendStateStore {
  private readonly database: Database;
  private readonly capability_sources = new Map<string, string>();
  readonly usage_refresh = new UsageRefreshRun(usage_refresh_pair_key);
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
  read_usage(backend_key: BackendInstanceId, machine_id?: string): CachedBackendUsage | null {
    return this.database.read((sql) => backend_card_state(sql).read_usage(backend_key, machine_id));
  }
  read_account_usage(backend_key: BackendInstanceId, machine_id?: string): UsageAccount | null {
    return this.database.read((sql) =>
      backend_card_state(sql, this.usage_refresh.view()).read_account_usage(
        backend_key,
        machine_id,
      ),
    );
  }
  read_card(backend_key: BackendInstanceId, machine_id?: string): BackendCardRead {
    return this.database.read((sql) =>
      read_backend_card(sql, machine_id ?? home_machine_id(sql), backend_key),
    );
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
    machine_id: string | undefined,
    account: BackendUsageAccount = { account_label: null, account_detail: null },
  ): void {
    if (result.outcome !== 'succeeded' || result.observed_at === null)
      throw new Error('only a successful observed usage result can be kept');
    this.database.write((tx) => {
      const machine = machine_id ?? home_machine_id(tx);
      tx.run(
        'INSERT INTO machine_backend_state(machine_id,backend_key,usage_json) VALUES (?,?,?) ON CONFLICT(machine_id,backend_key) DO UPDATE SET usage_json=excluded.usage_json',
        [
          machine,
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
    machine_id: string | undefined,
    failed_at = new Date(),
    account?: BackendUsageAccount,
  ): void {
    if (result.outcome === 'succeeded' || result.outcome === 'unsupported')
      throw new Error('only a refresh that failed is kept as a failure');
    this.database.write((tx) => {
      const machine = machine_id ?? home_machine_id(tx);
      const row = tx.get<{ usage_json: string | null }>(
        'SELECT usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine, result.backend_key],
      );
      const kept = row?.usage_json ? JSON.parse(row.usage_json) : {};
      // An unavailable machine or a thrown refresh can supply no fresh card.
      const account_label =
        account === undefined
          ? (read_card_account(tx, machine, result.backend_key)?.account_label ??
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
        [machine, result.backend_key, JSON.stringify({ ...kept, failure })],
      );
    });
  }
  /**
   * A backend that confirms it does not report allowance is not a failure. Drop any stored failure
   * for this exact machine and backend, so a stale offline warning from an earlier read clears.
   * Keep real figures if the row still holds them.
   */
  clear_usage(backend_key: BackendInstanceId, machine_id?: string): void {
    this.database.write((tx) => {
      const machine = machine_id ?? home_machine_id(tx);
      const row = tx.get<{ usage_json: string | null }>(
        'SELECT usage_json FROM machine_backend_state WHERE machine_id=? AND backend_key=?',
        [machine, backend_key],
      );
      if (!row?.usage_json) return;
      const value = JSON.parse(row.usage_json);
      if (value.failure === undefined) return;
      // A row that only ever held a failure drops whole. A row with figures keeps them.
      if (value.observed_at === undefined || value.observed_at === null) {
        tx.run(
          'UPDATE machine_backend_state SET usage_json=NULL WHERE machine_id=? AND backend_key=?',
          [machine, backend_key],
        );
        return;
      }
      delete value.failure;
      tx.run('UPDATE machine_backend_state SET usage_json=? WHERE machine_id=? AND backend_key=?', [
        JSON.stringify(value),
        machine,
        backend_key,
      ]);
    });
  }
  /** Both refresh routes save a result through here, so a failure is never dropped. */
  keep_usage_result(
    result: BackendUsageResult,
    machine_id: string | undefined,
    account?: BackendUsageAccount,
  ): void {
    if (result.outcome === 'unsupported') this.clear_usage(result.backend_key, machine_id);
    else if (result.outcome !== 'succeeded')
      this.keep_failed_usage(result, machine_id, undefined, account);
    else if (result.observed_at !== null) this.keep_successful_usage(result, machine_id, account);
  }
  read_failed_usage(
    backend_key: BackendInstanceId,
    machine_id?: string,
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
        conversation_machine_id(sql, conversation_id) ?? home_machine_id(sql),
      ),
    );
  }
  models_of_account(snapshot: BackendSnapshot, machine_id?: string) {
    return this.database.read((sql) =>
      models_of_account(sql, machine_id ?? home_machine_id(sql), snapshot),
    );
  }
  keep_vps_model_list(snapshot: BackendSnapshot): void {
    this.database.write((tx) => save_machine_model_list(tx, home_machine_id(tx), snapshot));
  }
  write_model_enablement(
    backend_key: BackendInstanceId,
    model: Pick<BackendModel, 'model_id' | 'resolved_model_id'>,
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
/** Keep one machine's list. It feeds the picker, so a model it omits keeps its switch-off. */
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
export function stored_catalog(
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
export function backend_is_ready(
  sql: ReadSql,
  machine: string,
  backend: BackendInstanceId,
): boolean {
  const card = stored_catalog(sql, machine, backend);
  return card !== null && card.installed && card.identity?.status !== 'unauthenticated';
}
export function model_ids(model: Pick<BackendModel, 'model_id' | 'resolved_model_id'>): string[] {
  return model.resolved_model_id && model.resolved_model_id !== model.model_id
    ? [model.model_id, model.resolved_model_id]
    : [model.model_id];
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
  const machine = conversation_machine_id(sql, conversation_id) ?? home_machine_id(sql);
  for (const id of ids) {
    const reason = model_refusal(sql, backend, id, machine);
    if (reason) return reason;
  }
  return null;
}
/** Only a switch-off in Settings refuses a model. A list never does: the tool knows what it runs. */
export function model_refusal(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
): string | null {
  const disabled = disabled_models(sql, backend_key);
  if (!disabled.size) return null;
  const snapshot = stored_catalog(sql, machine, backend_key);
  const target = model_id || snapshot?.default_model_id;
  if (!target) return null;
  const matches = (snapshot?.available_models ?? []).filter((m) => model_ids(m).includes(target));
  return disabled.has(target) || matches.some((m) => model_ids(m).some((id) => disabled.has(id)))
    ? 'Model "' +
        model_name(target, matches[0]?.display_name) +
        '" is disabled. Choose an enabled model.'
    : null;
}
/**
 * A machine's own models, then those that another machine lists for the same signed-in account.
 * Claude's menu differs between machines of one account, and each of them can run the others' models.
 */
export function models_of_account(
  sql: ReadSql,
  machine: string,
  snapshot: BackendSnapshot,
): readonly BackendModel[] {
  const account = signed_in_account(snapshot);
  // Another machine's list must not bring back a choice that this machine's agent called invalid. A
  // pending card can lack such a choice too, and it does not say so.
  if (
    account === null ||
    !snapshot.available_models.length ||
    snapshot.model_read === 'pending' ||
    snapshot.model_read === 'model_refused'
  )
    return snapshot.available_models;
  const models = [...snapshot.available_models];
  const listed = new Set(models.flatMap(model_ids));
  for (const row of sql.all<{ snapshot_json: string }>(
    'SELECT card.snapshot_json FROM machine_backend_snapshots card JOIN machines USING(machine_id) ' +
      'WHERE card.backend_key=? AND card.machine_id<>? ORDER BY card.machine_id',
    [snapshot.backend_key, machine],
  )) {
    const other = decode_machine_snapshot(row.snapshot_json);
    if (signed_in_account(other) !== account) continue;
    for (const model of other.available_models) {
      if (model_ids(model).some((id) => listed.has(id))) continue;
      models.push(model);
      for (const id of model_ids(model)) listed.add(id);
    }
  }
  return models;
}
/** The models that an agent listed on the machines of the person. */
export function models_seen(sql: ReadSql, backend_key: string): readonly BackendModel[] {
  const models = new Map<string, BackendModel>();
  for (const { snapshot_json } of sql.all<{ snapshot_json: string }>(
    'SELECT card.snapshot_json FROM machine_backend_snapshots card JOIN machines USING(machine_id) ' +
      'WHERE card.backend_key=? ORDER BY card.machine_id',
    [backend_key],
  ))
    for (const model of decode_machine_snapshot(snapshot_json).available_models)
      if (!models.has(model.model_id)) models.set(model.model_id, model);
  return [...models.values()];
}
const signed_in_account = (snapshot: BackendSnapshot): string | null =>
  snapshot.identity?.status === 'authenticated' ? snapshot.identity.account_label : null;
/** After the tool said that it cannot use `model_id`: the newer model of its line, or null. */
export function newer_model(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
): BackendModel | null {
  const row = sql.get<{ snapshot_json: string }>(
    'SELECT snapshot_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
    [machine, backend_key],
  );
  if (!row) return null;
  const disabled = disabled_models(sql, backend_key);
  return newest_of_same_line(
    model_id,
    models_of_account(sql, machine, decode_machine_snapshot(row.snapshot_json)).filter(
      (model) => !model_ids(model).some((id) => disabled.has(id)),
    ),
    model_ids,
  );
}
/**
 * The tool said that it cannot use the model of a conversation. What it runs with next, and what
 * the failed turn says: the newer model, or one clear message when the line has none.
 */
export function replace_model(
  sql: ReadSql,
  conversation: {
    readonly conversation_id: string;
    readonly backend_key: BackendInstanceId;
    readonly reasoning_effort: string | null;
  },
  model_id: string,
): { selection: SelectionChange | null; model_name: string; message: string } {
  const { backend_key, reasoning_effort } = conversation;
  const machine =
    conversation_machine_id(sql, conversation.conversation_id) ?? home_machine_id(sql);
  const newer = newer_model(sql, backend_key, model_id, machine);
  const tool = built_in_driver_of(backend_key)?.client.label ?? backend_key;
  const refused = `${tool} says that it cannot use the model "${model_name(model_id)}".`;
  if (newer === null)
    return {
      selection: null,
      model_name: '',
      message: `${refused} It lists no newer model of the same line. Choose another model.`,
    };
  const name = model_name(newer.model_id, newer.display_name);
  const efforts = newer.reasoning_effort_options;
  return {
    selection: {
      model: newer.model_id,
      reasoning_effort:
        reasoning_effort !== null && (efforts ?? [reasoning_effort]).includes(reasoning_effort)
          ? reasoning_effort
          : null,
    },
    model_name: name,
    message: `${refused} The agent continues with ${name}.`,
  };
}
/** Machine reads are asynchronous. Finish discovery before the transaction uses the default. */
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
  // A named model needs no list. Only the default comes from one.
  if (model) return model;
  const source = sources.get(database)?.(machine);
  return default_choice(
    source
      ? await source.snapshot(backend, { refresh: true, discover_update_advisory: false })
      : database.read((sql) => stored_catalog(sql, machine, backend)),
  );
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
export function require_usable_model(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
): void {
  const refusal = model_refusal(sql, backend_key, model_id, machine);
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
  const saved = sql.get<{ snapshot_json: string }>(
    'SELECT snapshot_json FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?',
    [machine_id, backend_key],
  )?.snapshot_json;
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
export function backend_card_state(sql: ReadSql, usage_refresh: UsageRefreshView | null = null) {
  return {
    read_account_usage: (backend_key: BackendInstanceId, machine_id = home_machine_id(sql)) =>
      read_machine_usage_account(sql, usage_refresh, machine_id, backend_key),
    read_usage(
      backend_key: BackendInstanceId,
      machine_id = home_machine_id(sql),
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
      machine_id = home_machine_id(sql),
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
    models_of_account: (snapshot: BackendSnapshot, machine_id = home_machine_id(sql)) =>
      models_of_account(sql, machine_id, snapshot),
    read_card: (backend_key: BackendInstanceId, machine_id = home_machine_id(sql)) =>
      read_backend_card(sql, machine_id, backend_key),
  };
}
