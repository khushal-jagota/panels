import type { BackendModel, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';

const numbers = (id: string) => (id.match(/\d+/g) ?? []).map(Number);
function compare_versions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? -1) - (right[index] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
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
