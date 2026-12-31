import { PlannerError } from '../../core/contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';

export interface RunChoice {
  readonly backend_key: BackendInstanceId;
  /** Null: nobody named an account, so the default runs. A conversation always has one. */
  readonly account_id: string | null;
  readonly model: string;
  readonly reasoning_effort: string | null;
}
export interface SelectionChange {
  readonly backend_key?: BackendInstanceId;
  readonly account_id?: string;
  readonly model: string;
  readonly reasoning_effort: string | null;
}
export interface NamedChoice {
  readonly backend_key?: BackendInstanceId | null;
  /** Null names the default account. Absent names none. */
  readonly account_id?: string | null;
  readonly model?: string | null;
  readonly reasoning_effort?: string | null;
}

function same_choice(a: RunChoice, b: RunChoice): boolean {
  return (
    a.backend_key === b.backend_key &&
    a.account_id === b.account_id &&
    a.model === b.model &&
    a.reasoning_effort === b.reasoning_effort
  );
}

export function names_a_choice(named: NamedChoice): boolean {
  return (
    named.backend_key != null ||
    named.account_id !== undefined ||
    named.model != null ||
    named.reasoning_effort !== undefined
  );
}
/** A choice that names no account keeps the saved one. Null is a choice too: the default. */
export function kept_account(named: string | null | undefined, saved: string | null) {
  return named === undefined ? saved : named;
}
export function whole_pick(
  named: NamedChoice,
  base: RunChoice,
  options: { readonly backend_fixed: boolean; readonly can_change_account?: boolean },
): RunChoice | null {
  const backend_key = named.backend_key ?? base.backend_key;
  const same_backend = backend_key === base.backend_key;
  if (!same_backend && options.backend_fixed)
    throw new PlannerError(
      'validation',
      'a conversation keeps its backend; start a new conversation to use another one',
      { backend_key, current_backend_key: base.backend_key },
    );
  if (
    options.backend_fixed &&
    !options.can_change_account &&
    named.account_id != null &&
    named.account_id !== base.account_id
  )
    throw new PlannerError(
      'validation',
      'a conversation keeps its account; start a new conversation to use another one',
      { account_id: named.account_id, current_account_id: base.account_id },
    );
  if (!same_backend && (named.model == null || !named.model.trim()))
    throw new PlannerError('validation', 'a choice of another backend has to name its model', {
      backend_key,
    });
  const pick: RunChoice = {
    backend_key,
    account_id: options.backend_fixed
      ? (named.account_id ?? base.account_id)
      : kept_account(named.account_id, same_backend ? base.account_id : null),
    model: named.model != null && named.model.trim() ? named.model : base.model,
    reasoning_effort:
      named.reasoning_effort !== undefined
        ? named.reasoning_effort
        : same_backend
          ? base.reasoning_effort
          : null,
  };
  return same_choice(pick, base) ? null : pick;
}

export function selection_change_of(
  pick: RunChoice | null,
  account_id?: string,
  backend_key?: BackendInstanceId,
): SelectionChange | null {
  return pick === null
    ? null
    : {
        ...(backend_key === undefined ? {} : { backend_key }),
        ...(account_id === undefined ? {} : { account_id }),
        model: pick.model,
        reasoning_effort: pick.reasoning_effort,
      };
}

/** Older machines still send the three change fields, so the executor wire must keep them. */
export interface WireSelectionFields {
  readonly model_change?: string | null;
  readonly reasoning_effort_change?: string | null;
  readonly reasoning_effort_is_set?: boolean;
}
export function wire_selection_fields(
  change: SelectionChange | null,
): Required<WireSelectionFields> {
  return change === null
    ? { model_change: null, reasoning_effort_change: null, reasoning_effort_is_set: false }
    : {
        model_change: change.model,
        reasoning_effort_change: change.reasoning_effort,
        reasoning_effort_is_set: true,
      };
}
/** An older peer can send a partial change, which whole_pick completes. */
export function selection_change_from_wire(
  fields: WireSelectionFields,
  running: { readonly model: string | null; readonly reasoning_effort: string | null },
): SelectionChange | null {
  const effort_named =
    Boolean(fields.reasoning_effort_is_set) || fields.reasoning_effort_change != null;
  const effort = effort_named ? (fields.reasoning_effort_change ?? null) : undefined;
  if (running.model === null)
    return fields.model_change == null
      ? null
      : {
          model: fields.model_change,
          reasoning_effort: effort === undefined ? running.reasoning_effort : effort,
        };
  // The backend cannot change on the wire, so any one key stands for both sides of it.
  const backend_key = '' as BackendInstanceId;
  return selection_change_of(
    whole_pick(
      { model: fields.model_change, reasoning_effort: effort },
      {
        backend_key,
        account_id: null,
        model: running.model,
        reasoning_effort: running.reasoning_effort,
      },
      { backend_fixed: true },
    ),
  );
}
