/** One reader for the model list that an ACP agent gives as session options. */
import {
  RequestError,
  type SessionConfigOption,
  type SessionConfigSelectOption,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import {
  MODEL_LEVEL_TIMEOUT_SECONDS,
  MODEL_NAMES_WAIT_SECONDS,
  MODEL_READ_CLEANUP_SECONDS,
} from '../../conversation/snapshot/configuration.ts';
import {
  model_read_facts,
  type CatalogAnswer,
  type ModelRead,
  type ModelReadFacts,
} from '../../conversation/snapshot/contracts.ts';

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>;
export type ChooseOption = (
  id: string,
  value: string,
  signal: AbortSignal,
) => Promise<SetSessionConfigOptionResponse>;
/** The models that the agent named, and the one its session runs. */
export interface ModelNames {
  readonly option_id: string;
  readonly current: string;
  readonly entries: readonly SessionConfigSelectOption[];
}
/** What the checks after the names proved so far. */
export interface ModelChecks {
  readonly levels: Map<string, readonly string[] | null>;
  readonly unread: Set<string>;
  /** Choices that the agent called invalid. The menu leaves them out. */
  readonly hidden: Set<string>;
  /** A model did not open, and not only because its time was over. */
  refused: boolean;
}
/** Checks the named models one by one and records each result, so a stop keeps the earlier ones. */
export type CheckModels = (
  names: ModelNames,
  choose: ChooseOption,
  checks: ModelChecks,
  stop: AbortSignal,
) => Promise<void>;
export interface ModelListRecipe {
  /** The fixed warning for an agent that names no model. */
  readonly no_models: string;
  offer_default?(model: string): boolean;
  /** The fixed warning for an agent that refused to open a model it named. */
  readonly refusal?: string;
  model_name?(id: string, name: string): string;
  /** Absent: the first reply is the whole answer. */
  readonly check_models?: CheckModels;
}

export function select_option(
  options: readonly SessionConfigOption[],
  category: 'model' | 'thought_level',
): SelectOption | undefined {
  return options.find(
    (option): option is SelectOption => option.type === 'select' && option.category === category,
  );
}
export function select_values(option: SelectOption): readonly SessionConfigSelectOption[] {
  return option.options.flatMap((entry) => ('value' in entry ? [entry] : entry.options));
}
function offered_levels(options: readonly SessionConfigOption[]): readonly string[] | null {
  const option = select_option(options, 'thought_level');
  const values = option === undefined ? [] : select_values(option).map(({ value }) => value);
  return values.length ? values : null;
}

// Invalid parameters and resource not found. Other codes do not say that the model is unusable.
const REJECTION_CODES: ReadonlySet<number> = new Set([-32602, -32002]);

/** For an agent that reports the reasoning levels of the selected model only. */
export const check_each_model: CheckModels = async (names, choose, checks, stop) => {
  for (const { value } of names.entries) if (value !== names.current) checks.unread.add(value);
  for (const value of [...checks.unread]) {
    if (stop.aborted) return;
    const limit = AbortSignal.any([stop, AbortSignal.timeout(MODEL_LEVEL_TIMEOUT_SECONDS * 1000)]);
    try {
      const { configOptions } = await choose(names.option_id, value, limit);
      // A reply about another model must not give this one its levels.
      if (select_option(configOptions, 'model')?.currentValue !== value) continue;
      checks.levels.set(value, offered_levels(configOptions));
      checks.unread.delete(value);
    } catch (error) {
      if (limit.aborted) continue;
      // An agent that ended or sent an unreadable reply did not open the model either.
      checks.refused = true;
      if (!(error instanceof RequestError) || !REJECTION_CODES.has(error.code)) continue;
      checks.hidden.add(value);
      checks.unread.delete(value);
    }
  }
};

function checked_answer(
  names: ModelNames,
  initial: readonly SessionConfigOption[],
  checks: ModelChecks,
  recipe: ModelListRecipe,
  pending: boolean,
): CatalogAnswer {
  const refusal = checks.refused ? (recipe.refusal ?? null) : null;
  const facts: ModelReadFacts = {
    unread: new Set(checks.unread),
    hidden: new Set(checks.hidden),
    refusal,
  };
  const model_read: ModelRead | undefined = pending
    ? 'pending'
    : checks.refused
      ? 'model_refused'
      : checks.unread.size
        ? 'levels_missing'
        : undefined;
  return answer({
    models: names.entries
      .filter(({ value }) => !checks.hidden.has(value))
      .map(({ value, name }) =>
        model({
          model_id: value,
          display_name: recipe.model_name?.(value, name) ?? name,
          reasoning_effort_options: checks.levels.get(value) ?? null,
        }),
      ),
    reasoning_effort_options: [
      ...new Set([...checks.levels.values()].flatMap((levels) => levels ?? [])),
    ],
    default_model_id: recipe.offer_default?.(names.current) === false ? null : names.current,
    default_reasoning_effort: select_option(initial, 'thought_level')?.currentValue ?? null,
    diagnoses: refusal === null ? [] : [refusal],
    complete: model_read === undefined,
    ...(model_read ? { model_read } : {}),
    ...(model_read || checks.hidden.size ? { [model_read_facts]: facts } : {}),
  });
}

export async function read_model_list(
  initial: readonly SessionConfigOption[],
  recipe: ModelListRecipe,
  read: {
    readonly choose: ChooseOption;
    readonly stop: AbortSignal;
    /** When the whole read must be over, on the `performance.now()` clock. */
    readonly deadline_ms: number;
    /** Gets the names when the checks need longer than a moment, and then the result. */
    report(names: CatalogAnswer): void;
  },
): Promise<CatalogAnswer> {
  const option = select_option(initial, 'model');
  const entries = option === undefined ? [] : select_values(option);
  if (option === undefined || !entries.length) return answer({ diagnoses: [recipe.no_models] });
  const names: ModelNames = { option_id: option.id, current: option.currentValue, entries };
  const checks: ModelChecks = {
    levels: new Map([[option.currentValue, offered_levels(initial)]]),
    unread: new Set(),
    hidden: new Set(),
    refused: false,
  };
  if (recipe.check_models) {
    // A timeout takes whole milliseconds only.
    const left_ms = Math.floor(
      Math.max(0, read.deadline_ms - MODEL_READ_CLEANUP_SECONDS * 1000 - performance.now()),
    );
    const stop = AbortSignal.any([read.stop, AbortSignal.timeout(left_ms)]);
    const checked = recipe.check_models(names, read.choose, checks, stop);
    const wait_ms = Math.min(MODEL_NAMES_WAIT_SECONDS * 1000, left_ms);
    const timer = setTimeout(
      () => read.report(checked_answer(names, initial, checks, recipe, true)),
      wait_ms,
    );
    try {
      await checked;
    } finally {
      clearTimeout(timer);
    }
  }
  const result = checked_answer(names, initial, checks, recipe, false);
  read.report(result);
  return result;
}

/**
 * Answers with the names when they come before the end of the read. The read then goes on, and
 * `later` gives its result after the agent stopped.
 */
export async function answer_names_first(
  run: (report: (names: CatalogAnswer) => void) => Promise<CatalogAnswer>,
  stop: () => void,
): Promise<CatalogAnswer> {
  const first = Promise.withResolvers<CatalogAnswer>();
  let reported: CatalogAnswer | undefined;
  const finished = run((names) => {
    reported = names;
    if (names.model_read === 'pending') first.resolve(names);
  }).catch((error: unknown) => {
    // The agent named its models, so a failure to stop it does not empty the list.
    if (reported === undefined) throw error;
    console.warn('The agent of a model read did not stop cleanly.');
    return reported.model_read === 'pending'
      ? { ...reported, model_read: 'levels_missing' as const }
      : reported;
  });
  const result = await Promise.race([finished, first.promise]);
  const facts = result[model_read_facts];
  return result.model_read === 'pending' && facts
    ? { ...result, [model_read_facts]: { ...facts, later: { finished, stop } } }
    : result;
}
