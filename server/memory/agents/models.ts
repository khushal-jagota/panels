import type { BackendModel, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import { compare_versions, model_line } from '../../conversation/logic/model_line.ts';

export const full_model_id = (model: BackendModel) => model.resolved_model_id ?? model.model_id;

export function newest_of_family(
  models: BackendSnapshot['available_models'],
  family: string | undefined,
): string | null {
  if (family === undefined) return null;
  const version = (model: BackendModel) => model_line(full_model_id(model))?.version ?? [];
  return (
    models
      .filter((model) => full_model_id(model).toLowerCase().includes(family))
      .sort((left, right) => compare_versions(version(right), version(left)))[0]?.model_id ?? null
  );
}
