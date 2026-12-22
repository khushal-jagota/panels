/** Public cards use the shared field names and UTC timestamp text. */
import type { ProviderOptionDescriptor } from '../../../web/src/lib/usage/contracts/model.ts';
import type { BackendModel, BackendSnapshot, CardDriver } from './contracts.ts';
import { model_ids, type BackendStateStore } from '../backend_state.ts';
import { model_name } from '../logic/model_name.ts';
import type { BackendUsageWindow } from '../backend_usage/contracts.ts';
import { remaining_percent } from '../backend_usage/logic/windows.ts';
import { usage_window_model_ids } from '../backend_usage/logic/scopes.ts';
import { usage_failure_json } from '../backend_usage/accounts.ts';
import type { SignInSession } from '../../drivers/core/sign_in.ts';
export function datetime_json(value: Date): string {
  const iso = value.toISOString();
  return iso.endsWith('.000Z')
    ? iso.slice(0, -5) + 'Z'
    : iso.replace(/\.(\d{3})Z$/, (_match, fraction: string) => '.' + fraction + '000Z');
}
/**
 * A card window in the shape cards have always had: `model_id` is the provider's scope, and
 * `model_ids` the catalog models it covers. A window without a reset time stays off cards,
 * whose readers require one. The Limits page shows it.
 */
function card_usage_windows(
  windows: readonly BackendUsageWindow[],
  models: BackendSnapshot['available_models'],
) {
  const covered = usage_window_model_ids(windows, models);
  return windows.flatMap((window, index) =>
    window.resets_at === null
      ? []
      : [
          {
            kind: window.kind,
            used_percent: window.used_percent,
            remaining_percent: remaining_percent(window.used_percent),
            resets_at: datetime_json(window.resets_at),
            model_id: window.model_scope,
            model_ids: covered[index]!,
          },
        ],
  );
}
/** What a card says beyond its probe. Another machine's card: its driver, and false for both. */
export interface CardFacts {
  /** The driver behind this card, or null. */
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
export function snapshot_json(
  snapshot: BackendSnapshot,
  backend_state: Pick<
    BackendStateStore,
    'read_account_usage' | 'read_disabled_models' | 'read_card' | 'models_of_account'
  > | null,
  facts: CardFacts,
  machine_id?: string,
) {
  const identity = snapshot.identity;
  const advisory = snapshot.update_advisory;
  // The account this machine signs in to, as the Usage page shows it.
  const account = backend_state?.read_account_usage(snapshot.backend_key, machine_id) ?? null;
  const card = backend_state?.read_card(snapshot.backend_key, machine_id) ?? null;
  const disabled = backend_state?.read_disabled_models(snapshot.backend_key) ?? new Set<string>();
  const enabled = (entry: BackendModel) => !model_ids(entry).some((id) => disabled.has(id));
  const models =
    backend_state?.models_of_account(snapshot, machine_id) ?? snapshot.available_models;
  const initial = models.find(
    (m) => snapshot.default_model_id && model_ids(m).includes(snapshot.default_model_id),
  );
  const default_model_id = initial
    ? enabled(initial)
      ? initial.model_id
      : null
    : snapshot.default_model_id;
  return {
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
            login_command: identity.login_command,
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
            detail: advisory.detail,
          },
    ...(snapshot.model_read ? { model_read: snapshot.model_read } : {}),
    diagnoses: [...snapshot.diagnoses],
    /** When the machine last answered for this card. Null: never, or before Panels kept it. */
    read_at: card?.read_at ? datetime_json(card.read_at) : null,
    /** The last read since then that the machine did not answer. The card above is older. */
    refresh_failure: card?.refresh_failure
      ? {
          failed_at: datetime_json(card.refresh_failure.failed_at),
          reason: card.refresh_failure.reason,
        }
      : null,
    cached_usage:
      account === null
        ? null
        : {
            observed_at: account.observed_at === null ? null : datetime_json(account.observed_at),
            windows: card_usage_windows(account.windows, models),
            /** A refresh is asking for this account now. */
            checking: account.checking,
            failure: account.failure === null ? null : usage_failure_json(account.failure),
          },
    can_sign_in: facts.can_sign_in,
    ...(!snapshot.installed && facts.can_install === true ? { can_install: true } : {}),
    ...(!snapshot.installed && facts.install_note ? { install_note: facts.install_note } : {}),
    ...(!snapshot.installed && facts.install_failure !== undefined
      ? { install_failure: facts.install_failure }
      : {}),
    reports_allowance_usage: facts.reports_allowance_usage,
  };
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
