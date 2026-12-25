import type { BackendModel, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import type { MemoryAgentOption, MemoryChoices } from '../contracts.ts';

/** A long number is the date of a build, as in `claude-haiku-5-20260901`, and not a version. */
const numbers = (id: string) => (id.match(/\d+/g) ?? []).filter((n) => n.length < 6).map(Number);
function compare_versions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? -1) - (right[index] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
}
/** What the person chose, or the newest of the family. Null when one of the two is missing now. */
export function models_of(
  choices: Pick<MemoryChoices, 'small_model' | 'middle_model'>,
  agent: Pick<MemoryAgentOption, 'newest_small_model' | 'newest_middle_model'> | undefined,
): { readonly small_model: string; readonly middle_model: string } | null {
  if (agent === undefined) return null;
  const small_model = choices.small_model ?? agent.newest_small_model;
  const middle_model = choices.middle_model ?? agent.newest_middle_model;
  return small_model === null || middle_model === null ? null : { small_model, middle_model };
}
export const full_model_id = (model: BackendModel) => model.resolved_model_id ?? model.model_id;

/** A model list has no dates, so the numbers in the name of the model say which one is newer. */
export function newest_of_family(
  models: BackendSnapshot['available_models'],
  family: string | undefined,
): string | null {
  if (family === undefined) return null;
  return (
    models
      .filter((model) => full_model_id(model).toLowerCase().includes(family))
      .sort((left, right) =>
        compare_versions(numbers(full_model_id(right)), numbers(full_model_id(left))),
      )[0]?.model_id ?? null
  );
}
