/**
 * Usage by account: the one reading that the Usage page, the model popover and the iPhone show.
 * Each machine keeps its own figures for each backend. An account signed in on several machines
 * is one entry here, with its freshest figures. Machines never leave this module.
 */
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { list_machines } from '../../machines/data.ts';
import { list_accounts } from '../../agent_accounts/index.ts';
import {
  list_readings,
  read_account,
  type AccountKey,
  type AccountReading,
} from '../account_readings/index.ts';
import { datetime_json } from '../snapshot/presentation.ts';
import {
  MACHINE_UNAVAILABLE_DETAIL,
  type BackendUsageWindow,
  type CachedBackendUsage,
  type FailedBackendUsage,
} from './contracts.ts';
import { remaining_percent } from './logic/windows.ts';
import { usage_refresh_pair_key, type UsageRefreshView } from './refresh_run.ts';

export interface UsageAccount {
  readonly account_key: string;
  readonly backend_key: BackendInstanceId;
  readonly account_label: string | null;
  /** The accounts that use this login now. Empty while the program has one account. */
  readonly account_names: readonly string[];
  readonly plan: string | null;
  readonly observed_at: Date | null;
  readonly windows: readonly BackendUsageWindow[];
  readonly checking: boolean;
  readonly failure: FailedBackendUsage | null;
}
export interface UsageAccounts {
  readonly accounts: readonly UsageAccount[];
  readonly refresh: {
    readonly running: boolean;
    readonly accounts_checking: number;
    readonly accounts_in_run: number;
  };
}

/** Only an email names one account wherever it signs in. Any other label stays its machine's. */
function account_key(
  { machine_id, backend_key, account_id }: AccountKey,
  label: string | null,
): string {
  return label?.includes('@')
    ? JSON.stringify([backend_key, label.trim().toLowerCase()])
    : JSON.stringify([backend_key, null, machine_id, account_id]);
}
/** Claude's card says `max plan via claude.ai`. The plan is the word before `plan`. */
function plan_of(detail: string | null): string | null {
  const plan = /^\s*(\S+)\s+plan\b/i.exec(detail ?? '')?.[1];
  return plan ? plan[0]!.toUpperCase() + plan.slice(1) : null;
}

/** An added account that has no login on this machine, or whose login nobody saw there yet. */
function has_no_login(reading: AccountReading): boolean {
  const { backend_key, account_id, figures, failure, card, snapshot } = reading;
  if (account_id === backend_key || figures?.windows.length) return false;
  if (snapshot?.identity?.status === 'unauthenticated') return true;
  if (failure?.outcome === 'unauthenticated') return true;
  return card.read_at === null && figures === null && failure?.outcome !== 'failed';
}

interface Building {
  account_key: string;
  backend_key: BackendInstanceId;
  account_label: string | null;
  account_ids: Set<string>;
  detail: string | null;
  figures: CachedBackendUsage | null;
  checking: boolean;
  failures: (FailedBackendUsage | null)[];
}

/**
 * Figures and failures each belong to the account checked at the time.
 * Only a refresh in progress follows the machine's current sign-in.
 */
export function read_usage_accounts(sql: ReadSql, run: UsageRefreshView | null): UsageAccounts {
  const machines = new Set(list_machines(sql).map((machine) => machine.machine_id));
  const readings = list_readings(sql);
  const pairs = new Map(
    readings
      .filter(
        (row) =>
          row.figures ||
          row.failure ||
          (has_no_login(row) && row.snapshot?.identity?.status === 'unauthenticated'),
      )
      .map((row) => [usage_refresh_pair_key(row), row]),
  );
  for (const member of run?.members ?? []) {
    const key = usage_refresh_pair_key(member);
    if (!pairs.has(key)) pairs.set(key, read_account(sql, member));
  }
  const building = new Map<string, Building>();
  const entry = (pair: AccountKey, label: string | null) => {
    const { backend_key } = pair;
    const key = account_key(pair, label);
    let value = building.get(key);
    if (value === undefined) {
      value = {
        account_key: key,
        backend_key: backend_key as BackendInstanceId,
        account_label: label?.trim() || null,
        account_ids: new Set(),
        detail: null,
        figures: null,
        checking: false,
        failures: [],
      };
      building.set(key, value);
    }
    return value;
  };
  const is_pending = (pair: AccountKey) => run?.pending.has(usage_refresh_pair_key(pair)) ?? false;
  const without_login: AccountReading[] = [];
  for (const pair of pairs.values()) {
    const { machine_id, account: card, figures, failure, covered } = pair;
    if (!machines.has(machine_id)) continue;
    if (has_no_login(pair)) {
      if (pair.abilities?.reports_allowance_usage) without_login.push(pair);
      continue;
    }
    if (!covered) continue;
    const pending = is_pending(pair);
    const current = entry(
      pair,
      card?.account_label ?? figures?.account_label ?? failure?.account_label ?? null,
    );
    current.account_ids.add(pair.account_id);
    current.detail ??= card?.account_detail ?? null;
    current.checking ||= pending;
    const failed_account = failure && entry(pair, failure.account_label);
    failed_account?.failures.push(failure);
    if (failed_account !== current) current.failures.push(null);
    if (figures === null) continue;
    const owner = figures.account_label === null ? current : entry(pair, figures.account_label);
    const has_more = Boolean(figures.windows.length) && !owner.figures?.windows.length;
    const has_less = !figures.windows.length && Boolean(owner.figures?.windows.length);
    if (
      owner.figures === null ||
      has_more ||
      (!has_less && figures.observed_at > owner.figures.observed_at)
    ) {
      owner.figures = figures;
      if (figures.account_detail !== null) owner.detail = figures.account_detail;
    }
  }
  const elsewhere = new Set([
    ...[...building.values()].flatMap((value) => [...value.account_ids]),
    ...readings
      .filter((row) => row.card.read_at !== null && !has_no_login(row))
      .map((row) => row.account_id),
  ]);
  const nowhere = Map.groupBy(
    without_login.filter(({ account_id }) => !elsewhere.has(account_id)),
    ({ account_id }) => account_id,
  );
  for (const [account_id, places] of nowhere) {
    const only = entry(places[0]!, null);
    only.account_ids.add(account_id);
    only.checking = places.some(is_pending);
    for (const { failure, card, snapshot } of places)
      if (failure !== null) only.failures.push(failure);
      else if (card.read_at !== null && snapshot?.identity?.status === 'unauthenticated')
        only.failures.push({
          account_label: null,
          outcome: 'unauthenticated',
          detail: null,
          failed_at: card.read_at,
        });
  }
  const names_of = ({ backend_key, account_ids }: Building) => {
    const accounts = list_accounts(sql, backend_key);
    return accounts.length < 2
      ? []
      : accounts.filter(({ account_id }) => account_ids.has(account_id)).map(({ name }) => name);
  };
  const accounts = [...building.values()].map((value): UsageAccount => {
    const { failures } = value;
    const failed =
      failures.length > 0 && failures.every((failure) => failure !== null)
        ? failures.reduce((newest, failure) =>
            failure.failed_at > newest.failed_at ? failure : newest,
          )
        : null;
    return {
      account_key: value.account_key,
      backend_key: value.backend_key,
      account_label: value.account_label,
      account_names: names_of(value),
      plan: plan_of(value.detail),
      // The warning of a failure names the age of the figures, and here are none.
      observed_at:
        failed !== null && !value.figures?.windows.length
          ? null
          : (value.figures?.observed_at ?? null),
      windows: value.figures?.windows ?? [],
      checking: value.checking,
      failure: failed,
    };
  });
  const in_run = new Set(
    (run?.members ?? []).flatMap((pair) => {
      const account = account_of_pair(sql, accounts, pair);
      return account ? [account.account_key] : [];
    }),
  );
  return {
    accounts,
    refresh: {
      running: run !== null && run.members.length > 0,
      accounts_checking: accounts.filter((account) => account.checking).length,
      accounts_in_run: in_run.size,
    },
  };
}

export function account_of_pair(
  sql: ReadSql,
  accounts: readonly UsageAccount[],
  pair: AccountKey,
): UsageAccount | null {
  const reading = read_account(sql, pair);
  const label =
    reading.account?.account_label ??
    reading.figures?.account_label ??
    reading.failure?.account_label ??
    null;
  const wanted = account_key(pair, label);
  return accounts.find((account) => account.account_key === wanted) ?? null;
}

function failure_reason({ outcome, detail }: FailedBackendUsage): string {
  if (outcome === 'unauthenticated') return 'not signed in';
  if (outcome === 'failed') return 'the provider did not answer';
  if (detail === MACHINE_UNAVAILABLE_DETAIL) return 'the machine is unavailable';
  // The machine answered, and its own sentence says what was missing.
  return detail?.replace(/\.$/, '') ?? 'no figures were returned';
}
export function usage_failure_json(failure: FailedBackendUsage) {
  return {
    outcome: failure.outcome,
    reason: failure_reason(failure),
    detail: failure.detail,
    failed_at: datetime_json(failure.failed_at),
  };
}

export function usage_accounts_json(value: UsageAccounts, backend_ids: readonly string[]) {
  const order = (key: string) => {
    const index = backend_ids.indexOf(key);
    return index === -1 ? backend_ids.length : index;
  };
  const accounts = [...value.accounts].sort(
    (left, right) =>
      order(left.backend_key) - order(right.backend_key) ||
      (left.account_label ?? '').localeCompare(right.account_label ?? '') ||
      left.account_key.localeCompare(right.account_key),
  );
  const newest = accounts.reduce<Date | null>(
    (latest, account) =>
      account.observed_at !== null && (latest === null || account.observed_at > latest)
        ? account.observed_at
        : latest,
    null,
  );
  return {
    refresh: value.refresh,
    observed_at: newest === null ? null : datetime_json(newest),
    accounts: accounts.map((account) => ({
      account_key: account.account_key,
      backend_key: account.backend_key,
      account_label: account.account_label,
      account_names: account.account_names,
      plan: account.plan,
      observed_at: account.observed_at === null ? null : datetime_json(account.observed_at),
      windows: account.windows.map((window) => ({
        id: window.id,
        kind: window.kind,
        label: window.label,
        used_percent: window.used_percent,
        remaining_percent: remaining_percent(window.used_percent),
        resets_at: window.resets_at === null ? null : datetime_json(window.resets_at),
        model_scope: window.model_scope,
      })),
      checking: account.checking,
      failure: account.failure === null ? null : usage_failure_json(account.failure),
    })),
  };
}
