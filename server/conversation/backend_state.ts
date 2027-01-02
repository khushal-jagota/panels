import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { SelectionChange } from './logic/run_choice.ts';
import { read_conversation_account } from './record/data/run_choice.ts';
import { model_name } from './logic/model_name.ts';
import { newest_of_same_line } from './logic/model_line.ts';
import type { BackendModel, AccountSnapshotSource } from './snapshot/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import {
  type AccountKey,
  read_account,
  list_readings,
  keep_abilities,
  keep_card,
  keep_allowance,
} from './account_readings/index.ts';
import { account_for_start, initial_account } from '../agent_accounts/index.ts';
import { decode_machine_snapshot } from '../executor/backend_snapshot.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import type { BackendCardRead, BackendSnapshot } from './snapshot/contracts.ts';
import type {
  BackendUsageAccount,
  BackendUsageResult,
  CachedBackendUsage,
  FailedBackendUsage,
} from './backend_usage/contracts.ts';

import {
  account_of_pair,
  read_usage_accounts,
  type UsageAccount,
  type UsageAccounts,
} from './backend_usage/accounts.ts';
import {
  UsageRefreshRun,
  usage_refresh_pair_key,
  type UsageRefreshView,
} from './backend_usage/refresh_run.ts';
function key_of(machine_id: string, backend_key: string, account_id: string): AccountKey {
  return { machine_id, backend_key, account_id };
}
/** The card that a choice of a model reads: of the named account, or of the default one. */
function chosen_card(sql: ReadSql, machine: string, program: string, account_id: string | null) {
  const answer = account_for_start(sql, {
    program,
    account_id: account_id ?? initial_account(sql, program, machine),
    runs_on: machine,
  });
  return read_account(
    sql,
    key_of(machine, program, 'account_id' in answer ? answer.account_id : account_id!),
  );
}

export class BackendStateStore {
  private readonly database: Database;
  private readonly capability_sources = new Map<string, string>();
  readonly usage_refresh = new UsageRefreshRun(usage_refresh_pair_key);
  constructor(database: Database) {
    this.database = database;
    database.read((sql) => {
      for (const row of list_readings(sql))
        if (row.abilities && row.account_id === row.backend_key)
          this.capability_sources.set(
            JSON.stringify([row.machine_id, row.backend_key]),
            capability_source(sql, row.machine_id, row.backend_key),
          );
    });
  }
  read_usage(
    backend_key: BackendInstanceId,
    machine_id: string | undefined,
    account_id: string,
  ): CachedBackendUsage | null {
    return this.database.read((sql) =>
      backend_card_state(sql).read_usage(backend_key, machine_id, account_id),
    );
  }
  read_account_usage(
    backend_key: BackendInstanceId,
    machine_id: string | undefined,
    account_id: string,
  ): UsageAccount | null {
    return this.database.read((sql) =>
      backend_card_state(sql, this.usage_refresh.view()).read_account_usage(
        backend_key,
        machine_id,
        account_id,
      ),
    );
  }
  read_card(
    backend_key: BackendInstanceId,
    machine_id: string | undefined,
    account_id: string,
  ): BackendCardRead {
    return this.database.read((sql) =>
      read_backend_card(sql, machine_id ?? home_machine_id(sql), backend_key, account_id),
    );
  }

  read_machine_capabilities(
    machine_id: string,
    backend_key: BackendInstanceId,
  ): { can_sign_in: boolean; reports_allowance_usage: boolean } | null {
    return this.database.read(
      (sql) => read_account(sql, key_of(machine_id, backend_key, backend_key)).abilities,
    );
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
    const kept = this.database.write((tx) =>
      keep_abilities(tx, key_of(machine_id, backend_key, backend_key), value, source),
    );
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
    account: BackendUsageAccount,
    account_id: string,
  ): void {
    if (result.outcome !== 'succeeded' || result.observed_at === null)
      throw new Error('only a successful observed usage result can be kept');
    this.keep_usage_result(result, machine_id, account_id, account);
  }
  /**
   * Keep the latest refresh that did not succeed beside the last good figures, which stay as they
   * are. The next success replaces the whole row and so clears the failure.
   */
  keep_failed_usage(
    result: BackendUsageResult,
    machine_id: string | undefined,
    account_id: string,
    failed_at = new Date(),
    account?: BackendUsageAccount,
  ): void {
    if (result.outcome === 'succeeded' || result.outcome === 'unsupported')
      throw new Error('only a refresh that failed is kept as a failure');
    this.keep_usage_result(result, machine_id, account_id, account, failed_at);
  }
  keep_usage_result(
    result: BackendUsageResult,
    machine_id: string | undefined,
    account_id: string,
    account?: BackendUsageAccount,
    failed_at?: Date,
  ): void {
    this.database.write((tx) =>
      keep_allowance(
        tx,
        key_of(machine_id ?? home_machine_id(tx), result.backend_key, account_id),
        { ...result, account, failed_at },
      ),
    );
  }
  read_failed_usage(
    backend_key: BackendInstanceId,
    machine_id: string | undefined,
    account_id: string,
  ): FailedBackendUsage | null {
    return this.database.read((sql) =>
      backend_card_state(sql).read_failed_usage(backend_key, machine_id, account_id),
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
    account_id?: string,
  ): string | null {
    return this.database.read((sql) =>
      model_refusal(
        sql,
        backend_key,
        model_id,
        conversation_machine_id(sql, conversation_id) ?? home_machine_id(sql),
        account_id ?? read_conversation_account(sql, conversation_id),
      ),
    );
  }
  models_of_account(snapshot: BackendSnapshot, machine_id: string | undefined, account_id: string) {
    return this.database.read((sql) =>
      models_of_account(
        sql,
        key_of(machine_id ?? home_machine_id(sql), snapshot.backend_key, account_id),
        snapshot,
      ),
    );
  }
  keep_vps_model_list(snapshot: BackendSnapshot): void {
    this.database.write((tx) =>
      save_machine_model_list(tx, home_machine_id(tx), snapshot, snapshot.backend_key),
    );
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
  account_id: string,
): void {
  keep_card(tx, key_of(machine, snapshot.backend_key, account_id), { snapshot });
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
  account_id: string,
): void {
  keep_card(tx, key_of(machine, backend_key, account_id), { reason, failed_at: new Date() });
}
export function read_backend_card(
  sql: ReadSql,
  machine: string,
  backend_key: BackendInstanceId,
  account_id: string,
): BackendCardRead {
  return read_account(sql, key_of(machine, backend_key, account_id)).card;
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
  account_id: string,
): BackendUsageAccount | null {
  return read_account(sql, key_of(machine, backend_key, account_id)).account;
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
  account_id: string,
): boolean {
  return read_account(sql, key_of(machine, backend_key, account_id)).covered;
}
export function stored_catalog(
  sql: ReadSql,
  machine: string,
  backend_key: BackendInstanceId,
  account_id: string | null,
): BackendSnapshot | null {
  return chosen_card(sql, machine, backend_key, account_id).snapshot;
}
export function backend_is_ready(
  sql: ReadSql,
  machine: string,
  backend: BackendInstanceId,
): boolean {
  const card = stored_catalog(sql, machine, backend, null);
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
  const account_id = read_conversation_account(sql, conversation_id);
  for (const id of ids) {
    const reason = model_refusal(sql, backend, id, machine, account_id);
    if (reason) return reason;
  }
  return null;
}
/** Lists differ between machines. An unlisted ID can still work. */
export function model_refusal(...of: Parameters<typeof disabled_model>): string | null {
  const name = disabled_model(...of);
  if (name !== null) return `Model "${name}" is disabled. Choose an enabled model.`;
  const [sql, backend, id, machine, account] = of;
  if (!id) return null;
  const models = stored_catalog(sql, machine, backend, account)?.available_models;
  if (!models || models.some((model) => model_ids(model).includes(id))) return null;
  const tool = built_in_driver_of(backend)?.client.label;
  const match = models.find(
    ({ display_name }) =>
      display_name && (id === display_name || (tool && id === `${tool} ${display_name}`)),
  );
  return match ? `${id} is a display name. Use ${match.model_id}.` : null;
}
/** The name of the model as the lists of models show it. An empty choice is the default model. */
export function model_name_on(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
  account_id: string | null,
): string | null {
  const snapshot = stored_catalog(sql, machine, backend_key, account_id);
  const target = model_id || snapshot?.default_model_id;
  if (!target) return null;
  const model = snapshot?.available_models.find((m) => model_ids(m).includes(target));
  return model_name(target, model?.display_name);
}
/** The name of the model that this start uses, if a person disabled it. */
export function disabled_model(
  sql: ReadSql,
  backend_key: BackendInstanceId,
  model_id: string,
  machine: string,
  account_id: string | null,
): string | null {
  const disabled = disabled_models(sql, backend_key);
  if (!disabled.size) return null;
  const snapshot = stored_catalog(sql, machine, backend_key, account_id);
  const target = model_id || snapshot?.default_model_id;
  if (!target) return null;
  const matches = (snapshot?.available_models ?? []).filter((m) => model_ids(m).includes(target));
  return disabled.has(target) || matches.some((m) => model_ids(m).some((id) => disabled.has(id)))
    ? model_name(target, matches[0]?.display_name)
    : null;
}
/**
 * The selected account lists its models first. Other folders with the same login can add models.
 * Claude's menu differs between machines of one account, and each of them can run the others' models.
 */
export function models_of_account(
  sql: ReadSql,
  key: AccountKey,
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
  for (const row of list_readings(sql, { program: key.backend_key })) {
    if (row.machine_id === key.machine_id && row.account_id === key.account_id) continue;
    const other = row.snapshot;
    if (!other || signed_in_account(other) !== account) continue;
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
  account_id: string,
): BackendModel | null {
  const snapshot = stored_catalog(sql, machine, backend_key, account_id);
  if (!snapshot) return null;
  const disabled = disabled_models(sql, backend_key);
  return newest_of_same_line(
    model_id,
    models_of_account(sql, key_of(machine, backend_key, account_id), snapshot).filter(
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
    readonly account_id: string;
    readonly reasoning_effort: string | null;
  },
  model_id: string,
): { selection: SelectionChange | null; model_name: string; message: string } {
  const { backend_key, reasoning_effort } = conversation;
  const machine =
    conversation_machine_id(sql, conversation.conversation_id) ?? home_machine_id(sql);
  const newer = newer_model(sql, backend_key, model_id, machine, conversation.account_id);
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
type CatalogSource = (machine: string) => AccountSnapshotSource | null;
const sources = new WeakMap<Database, CatalogSource>();
export function bind_model_source(database: Database, source: CatalogSource): void {
  sources.set(database, source);
}
export async function discover_model(
  database: Database,
  machine: string,
  backend: BackendInstanceId,
  model: string,
  account_id: string | null,
): Promise<string> {
  // A named model needs no list. Only the default comes from one.
  if (model) return model;
  const source = sources.get(database)?.(machine);
  const account = database.read((sql) =>
    account_for_start(sql, {
      program: backend,
      account_id: account_id ?? initial_account(sql, backend, machine),
      machine_id: machine,
    }),
  );
  return default_choice(
    source && 'account_id' in account
      ? await source.snapshot(backend, {
          refresh: true,
          discover_update_advisory: false,
          account_id: account.account_id,
        })
      : database.read((sql) => stored_catalog(sql, machine, backend, account_id)),
  );
}
export function stored_default_model(
  sql: ReadSql,
  machine: string,
  backend: BackendInstanceId,
  account_id: string | null,
): string {
  return default_choice(stored_catalog(sql, machine, backend, account_id));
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
  account_id: string | null,
): void {
  const refusal = model_refusal(sql, backend_key, model_id, machine, account_id);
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

export function capability_source(sql: ReadSql, machine_id: string, backend_key: string) {
  return read_account(sql, key_of(machine_id, backend_key, backend_key)).source;
}
/** For one transaction: it reads the list of the usage accounts once. */
export function backend_card_state(sql: ReadSql, usage_refresh: UsageRefreshView | null = null) {
  const place = (machine_id: string | undefined) => machine_id ?? home_machine_id(sql);
  let usage: UsageAccounts | undefined;
  return {
    read_account_usage: (
      backend_key: BackendInstanceId,
      machine_id: string | undefined,
      account_id: string,
    ) =>
      account_of_pair(sql, (usage ??= read_usage_accounts(sql, usage_refresh)).accounts, {
        machine_id: place(machine_id),
        backend_key,
        account_id,
      }),
    read_usage(
      backend_key: BackendInstanceId,
      machine_id: string | undefined,
      account_id: string,
    ): CachedBackendUsage | null {
      return read_account(sql, key_of(place(machine_id), backend_key, account_id)).figures;
    },
    read_failed_usage(
      backend_key: BackendInstanceId,
      machine_id: string | undefined,
      account_id: string,
    ): FailedBackendUsage | null {
      return read_account(sql, key_of(place(machine_id), backend_key, account_id)).failure;
    },
    read_disabled_models: (backend_key: BackendInstanceId) => disabled_models(sql, backend_key),
    models_of_account: (
      snapshot: BackendSnapshot,
      machine_id: string | undefined,
      account_id: string,
    ) =>
      models_of_account(sql, key_of(place(machine_id), snapshot.backend_key, account_id), snapshot),
    read_card: (
      backend_key: BackendInstanceId,
      machine_id: string | undefined,
      account_id: string,
    ) => read_backend_card(sql, place(machine_id), backend_key, account_id),
  };
}
