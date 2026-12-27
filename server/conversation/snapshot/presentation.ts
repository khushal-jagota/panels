import type { ProviderOptionDescriptor } from '../../shared/usageModel.ts';
import type { BackendIdentity, BackendModel, BackendSnapshot, CardDriver } from './contracts.ts';
import { model_ids, type backend_card_state } from '../backend_state.ts';
import { model_name } from '../logic/model_name.ts';
import type { BackendUsageWindow } from '../backend_usage/contracts.ts';
import { remaining_percent } from '../backend_usage/logic/windows.ts';
import { usage_window_model_ids } from '../backend_usage/logic/scopes.ts';
import { usage_failure_json, type UsageAccount } from '../backend_usage/accounts.ts';
import type { AgentAccount } from '../../agent_accounts/index.ts';
import { empty_machine_snapshot } from '../../executor/backend_snapshot.ts';
import type { SignInSession } from '../../drivers/core/sign_in.ts';
export function datetime_json(value: Date): string {
  const iso = value.toISOString();
  return iso.endsWith('.000Z')
    ? iso.slice(0, -5) + 'Z'
    : iso.replace(/\.(\d{3})Z$/, (_match, fraction: string) => '.' + fraction + '000Z');
}
function limit_json(window: BackendUsageWindow, model_ids: string[]) {
  return {
    kind: window.kind,
    used_percent: window.used_percent,
    remaining_percent: remaining_percent(window.used_percent),
    resets_at: window.resets_at === null ? null : datetime_json(window.resets_at),
    model_id: window.model_scope,
    model_ids,
  };
}
type LimitJson = ReturnType<typeof limit_json>;
function has_reset_time(limit: LimitJson): limit is LimitJson & { resets_at: string } {
  return limit.resets_at !== null;
}
function account_usage_json(account: UsageAccount, models: BackendSnapshot['available_models']) {
  const covered = usage_window_model_ids(account.windows, models);
  return {
    observed_at: account.observed_at === null ? null : datetime_json(account.observed_at),
    windows: account.windows.map((window, index) => limit_json(window, covered[index]!)),
    checking: account.checking,
    failure: account.failure === null ? null : usage_failure_json(account.failure),
  };
}
/** Keep a window without a reset time off cards, because card readers require one. */
function card_usage_json(account: UsageAccount, models: BackendSnapshot['available_models']) {
  const usage = account_usage_json(account, models);
  return { ...usage, windows: usage.windows.filter(has_reset_time) };
}
export interface CardFacts {
  readonly driver: CardDriver | null;
  readonly can_sign_in: boolean;
  /** The agent's own entry and the machine's code both allow an install. */
  readonly can_install?: boolean;
  /** What to do before this machine can install the agent. */
  readonly install_note?: string;
  /** Why the last install on this machine failed. Null: none did. Absent: the machine was not asked. */
  readonly install_failure?: string | null;
  readonly reports_allowance_usage: boolean;
}
/** The model's own effort list as one reasoning select. The card list is no fallback. */
function option_descriptors(model: BackendModel): ProviderOptionDescriptor[] {
  const efforts = model.reasoning_effort_options;
  if (efforts === null || efforts.length === 0) return [];
  return [
    {
      type: 'select',
      id: 'reasoning_effort',
      label: 'Reasoning',
      role: 'reasoning',
      options: efforts.map((effort) => ({ id: effort, label: effort })),
    },
  ];
}
type CardState = Pick<
  ReturnType<typeof backend_card_state>,
  'read_account_usage' | 'read_disabled_models' | 'read_card' | 'models_of_account'
>;
export function snapshot_json(
  snapshot: BackendSnapshot,
  backend_state: CardState | null,
  facts: CardFacts,
  machine_id: string | undefined,
  account_id: string,
) {
  const identity = snapshot.identity;
  const advisory = snapshot.update_advisory;
  const account =
    backend_state?.read_account_usage(snapshot.backend_key, machine_id, account_id) ?? null;
  const card = backend_state?.read_card(snapshot.backend_key, machine_id, account_id) ?? null;
  const disabled = backend_state?.read_disabled_models(snapshot.backend_key) ?? new Set<string>();
  const enabled = (entry: BackendModel) => !model_ids(entry).some((id) => disabled.has(id));
  const models =
    backend_state?.models_of_account(snapshot, machine_id, account_id) ?? snapshot.available_models;
  const initial = models.find(
    (m) => snapshot.default_model_id && model_ids(m).includes(snapshot.default_model_id),
  );
  const default_model_id = initial
    ? enabled(initial)
      ? initial.model_id
      : null
    : snapshot.default_model_id;
  const name = facts.driver?.client.label ?? snapshot.backend_key;
  const state =
    identity?.status === 'authenticated'
      ? 'signed_in'
      : identity?.status === 'unauthenticated'
        ? 'signed_out'
        : identity?.status === 'unknown' && identity.detail
          ? 'unconfirmed'
          : 'unknown';
  const failure = card?.refresh_failure?.reason;
  const failed_read =
    failure ??
    (snapshot.models_failed
      ? (snapshot.diagnoses.at(-1) ??
        'The agent did not answer in time, or its model list could not be read.')
      : null);
  const reason =
    failure && !card?.read_at
      ? failure
      : !snapshot.installed
        ? `${name} is not installed.`
        : state === 'signed_out'
          ? (identity?.detail ?? `${name} is not signed in.`)
          : !models.some(enabled)
            ? (failed_read ?? `${name} has no available models on this machine.`)
            : null;
  const first = card?.read_at?.toISOString() ?? null;
  const login_time =
    snapshot.login_good_at ?? (state !== 'unknown' && !snapshot.login_failed ? first : null);
  const model_time =
    snapshot.models_good_at ??
    (snapshot.available_models.length && !snapshot.models_failed ? first : null);
  const login_reason =
    failure ??
    (snapshot.login_failed || state === 'unconfirmed'
      ? `Regular Staff could not read who ${name} is signed in as.`
      : state === 'signed_out'
        ? (identity?.detail ?? null)
        : null);
  const model_reason =
    failed_read ??
    (snapshot.installed && !snapshot.available_models.length && state !== 'signed_out'
      ? 'The agent did not answer in time, or its model list could not be read.'
      : null);
  return {
    readiness: {
      selectable: reason === null,
      reason,
      login: {
        state,
        last_good_at: login_time,
        stale: !!login_time && !!(failure || snapshot.login_failed),
        reason: login_reason,
      },
      models: {
        last_good_at: model_time,
        stale: !!model_time && !!model_reason,
        reason: model_reason,
      },
    },
    backend_key: snapshot.backend_key,
    installed: snapshot.installed,
    ...(facts.driver?.client.machine_named
      ? {
          machine_agent_name: snapshot.installed
            ? (snapshot.available_models[0]?.display_name ?? null)
            : null,
        }
      : {}),
    executable_path: snapshot.executable_path,
    version: snapshot.version,
    identity:
      identity === null
        ? null
        : {
            status: identity.status,
            account_label: identity.account_label,
            detail: identity.detail,
          },
    available_models: models.map((model) => ({
      model_id: model.model_id,
      display_name: model_name(model.model_id, model.display_name),
      selected_variant: model.selected_variant,
      version: model.version,
      resolved_model_id: model.resolved_model_id,
      detail: model.detail,
      reasoning_effort_options:
        model.reasoning_effort_options === null ? null : [...model.reasoning_effort_options],
      enabled: enabled(model),
      option_descriptors: option_descriptors(model),
      resolved_display_name: model.resolved_model_id
        ? model_name(
            model.resolved_model_id,
            model.display_name === model.model_id ? null : model.display_name,
          )
        : null,
    })),
    reasoning_effort_options: [...snapshot.reasoning_effort_options],
    default_model_id,
    default_reasoning_effort: snapshot.default_reasoning_effort,
    update_advisory:
      advisory === null
        ? null
        : {
            install_method: advisory.install_method,
            update_command:
              advisory.update_command === null ? null : advisory.update_command.join(' '),
            latest_version: advisory.latest_version,
            update_available: advisory.update_available,
            detail: snapshot.advisory_failed
              ? 'Run the updater on this machine to check for a new version.'
              : advisory.detail,
          },
    ...(snapshot.model_read ? { model_read: snapshot.model_read } : {}),
    diagnoses: [...snapshot.diagnoses],
    read_at: card?.read_at ? datetime_json(card.read_at) : null,
    refresh_failure: card?.refresh_failure
      ? {
          failed_at: datetime_json(card.refresh_failure.failed_at),
          reason: card.refresh_failure.reason,
        }
      : null,
    cached_usage: account === null ? null : card_usage_json(account, models),
    can_sign_in: facts.can_sign_in,
    ...(!snapshot.installed && facts.can_install === true ? { can_install: true } : {}),
    ...(!snapshot.installed && facts.install_note ? { install_note: facts.install_note } : {}),
    ...(!snapshot.installed && facts.install_failure !== undefined
      ? { install_failure: facts.install_failure }
      : {}),
    reports_allowance_usage: facts.reports_allowance_usage,
  };
}
export type BackendCard = ReturnType<typeof snapshot_json>;
/** Loading belongs to the live request and must never survive a restart. */
export function loading_card(card: BackendCard) {
  if (card.readiness.selectable) return card;
  const reason = 'Loading models…';
  return {
    ...card,
    refresh_failure: null,
    readiness: {
      ...card.readiness,
      reason,
      models: { ...card.readiness.models, loading: true, reason, stale: false },
    },
  };
}
interface AccountReading {
  readonly loading?: boolean;
  /** Null: this machine never answered for the account. A sign-in always gets an answer. */
  readonly snapshot: BackendSnapshot | null;
  /** The name of a machine whose code cannot run an added account. */
  readonly machine_too_old: string | null;
  readonly state: CardState;
  readonly driver: CardDriver | null;
  readonly machine_id: string;
}
/** One account in the card of its program. The first account is the login that the card is about. */
export function account_json(
  account: Pick<AgentAccount, 'account_id' | 'name' | 'is_default'>,
  program: BackendCard,
  reading: AccountReading,
) {
  const { account_id } = account;
  const { snapshot, state, machine_id } = reading;
  const value =
    account_id === program.backend_key ? program : added_account_card(account_id, program, reading);
  const card = reading.loading ? loading_card(value) : value;
  const usage = state.read_account_usage(program.backend_key, machine_id, account_id);
  const models = snapshot ? state.models_of_account(snapshot, machine_id, account_id) : [];
  return {
    account_id,
    name: account.name,
    is_default: account.is_default,
    readiness: card.readiness,
    identity: card.identity,
    available_models: card.available_models,
    reasoning_effort_options: card.reasoning_effort_options,
    default_model_id: card.default_model_id,
    default_reasoning_effort: card.default_reasoning_effort,
    ...(card.model_read ? { model_read: card.model_read } : {}),
    read_at: card.read_at,
    refresh_failure: card.refresh_failure,
    cached_usage: usage === null ? null : account_usage_json(usage, models),
  };
}
function added_account_card(
  account_id: string,
  program: BackendCard,
  { snapshot, machine_too_old, state, driver, machine_id }: AccountReading,
): BackendCard {
  const backend_key = program.backend_key;
  const never_signed_in: BackendIdentity = {
    status: 'unauthenticated',
    account_label: null,
    login_command: null,
    detail: null,
  };
  const card = snapshot_json(
    {
      ...(snapshot ?? empty_machine_snapshot(backend_key)),
      installed: program.installed,
      ...(snapshot === null && machine_too_old === null ? { identity: never_signed_in } : {}),
    },
    state,
    { driver, can_sign_in: false, reports_allowance_usage: false },
    machine_id,
    account_id,
  );
  if (machine_too_old === null) return card;
  const reason = `Update Regular Staff on ${machine_too_old} first.`;
  return { ...card, readiness: { ...card.readiness, selectable: false, reason } };
}
export function sign_in_json(sign_in: SignInSession) {
  return {
    sign_in: {
      session_id: sign_in.session_id,
      state: sign_in.state,
      verification_url: sign_in.verification_url,
      user_code: sign_in.user_code,
      started_at: sign_in_timestamp(sign_in.started_at),
      deadline_at: sign_in_timestamp(sign_in.deadline_at),
      detail: sign_in.detail,
      account_label: sign_in.account_label,
      paste: sign_in.paste ?? null,
    },
  };
}
function sign_in_timestamp(value: Date | string): string {
  return typeof value === 'string' ? value : datetime_json(value).replace(/Z$/, '+00:00');
}
