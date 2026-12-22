import { model_read_facts } from '../contracts.ts';
import type { BackendSnapshot, ModelReadFacts } from '../contracts.ts';
import { identity } from '../identity.ts';

export function with_previous_catalog(
  snapshot: BackendSnapshot,
  previous?: BackendSnapshot | null,
): BackendSnapshot {
  if (
    !(previous?.models_complete || previous?.model_read) ||
    snapshot.models_complete ||
    snapshot.available_models.length ||
    !snapshot.installed ||
    snapshot.identity?.status === 'unauthenticated' ||
    signs_in_to_another_account(snapshot, previous) ||
    snapshot.version !== previous.version ||
    snapshot.executable_path !== previous.executable_path
  )
    return snapshot;
  const facts = previous[model_read_facts];
  return {
    ...snapshot,
    // Without a word about the login, an old list would read as a login that works.
    identity: snapshot.identity ?? (previous.identity && identity('unknown')),
    available_models: previous.available_models,
    reasoning_effort_options: previous.reasoning_effort_options,
    default_model_id: previous.default_model_id,
    default_reasoning_effort: previous.default_reasoning_effort,
    models_complete: previous.models_complete,
    // A read that is over cannot still be pending.
    ...(previous.model_read
      ? { model_read: previous.model_read === 'pending' ? 'levels_missing' : previous.model_read }
      : {}),
    ...(facts ? { [model_read_facts]: finished_facts(facts) } : {}),
  };
}

/** A card with no word about any login can keep its list, because it claims no account. */
function signs_in_to_another_account(now: BackendSnapshot, before: BackendSnapshot): boolean {
  const label = now.identity?.account_label ?? null;
  const label_before = before.identity?.account_label ?? null;
  // An expired login can still name its account, so the names count in every state.
  if (label !== null) return label !== label_before;
  if (now.identity?.status !== 'authenticated') return false;
  return before.identity?.status !== 'authenticated' || label_before !== null;
}

function finished_facts({ unread, hidden, refusal }: ModelReadFacts): ModelReadFacts {
  return { unread, hidden, refusal };
}

/**
 * A model without an answer in this read keeps what the last read of the same agent and login
 * proved: its own levels, or that the agent called the choice invalid.
 */
export function with_known_models(
  snapshot: BackendSnapshot,
  previous?: BackendSnapshot | null,
): BackendSnapshot {
  const facts = snapshot[model_read_facts];
  if (
    !facts ||
    !previous ||
    snapshot.version !== previous.version ||
    snapshot.executable_path !== previous.executable_path ||
    snapshot.identity?.status !== previous.identity?.status ||
    snapshot.identity?.account_label !== previous.identity?.account_label
  )
    return snapshot;
  const before = previous[model_read_facts];
  const still_hidden = [...(before?.hidden ?? [])].filter((id) => facts.unread.has(id));
  const levels = new Map(
    previous.available_models.map((model) => [model.model_id, model.reasoning_effort_options]),
  );
  const available_models = snapshot.available_models
    .filter(({ model_id }) => !still_hidden.includes(model_id))
    .map((model) =>
      facts.unread.has(model.model_id)
        ? { ...model, reasoning_effort_options: levels.get(model.model_id) ?? null }
        : model,
    );
  const refusal = facts.refusal ?? (still_hidden.length ? (before?.refusal ?? null) : null);
  return {
    ...snapshot,
    available_models,
    reasoning_effort_options: [
      ...new Set([
        ...snapshot.reasoning_effort_options,
        ...available_models.flatMap((model) => model.reasoning_effort_options ?? []),
      ]),
    ],
    diagnoses: refusal === null ? snapshot.diagnoses : with_text(snapshot.diagnoses, refusal),
    ...(snapshot.model_read === 'levels_missing' && refusal !== null
      ? { model_read: 'model_refused' }
      : {}),
    [model_read_facts]: { ...facts, hidden: new Set([...facts.hidden, ...still_hidden]), refusal },
  };
}

function with_text(diagnoses: readonly string[], text: string): readonly string[] {
  return diagnoses.includes(text) ? diagnoses : [...diagnoses, text];
}

type CardModels = Pick<
  BackendSnapshot,
  | 'available_models'
  | 'reasoning_effort_options'
  | 'default_model_id'
  | 'default_reasoning_effort'
  | 'models_complete'
  | 'model_read'
  | typeof model_read_facts
>;
/** The card with names only, after the rest of its model read. */
export function with_finished_models(
  card: BackendSnapshot,
  models: CardModels,
  diagnoses: readonly string[],
): BackendSnapshot {
  const { model_read: _, [model_read_facts]: before, ...rest } = card;
  // The names can carry the refusal of an earlier read. This read decides if it still holds.
  const others = card.diagnoses.filter((text) => text !== before?.refusal);
  const finished = { ...rest, ...models, diagnoses: diagnoses.reduce(with_text, others) };
  return with_known_models(finished, card);
}
