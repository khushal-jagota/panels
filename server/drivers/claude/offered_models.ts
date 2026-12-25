import type { OfferedModel } from '../../agent_sign_ins/contracts.ts';
import { is_record } from '../../core/records.ts';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Reads https://platform.claude.com/docs/en/api/models/list, which has the newest model first. */
export function claude_offered_models(answer: unknown): readonly OfferedModel[] {
  const entries = is_record(answer) && Array.isArray(answer.data) ? answer.data : [];
  const models = entries.filter(
    (entry): entry is Record<string, unknown> & { id: string } =>
      is_record(entry) &&
      typeof entry.id === 'string' &&
      // Deprecated and retired models are closed to new work.
      (entry.lifecycle ?? 'active') === 'active',
  );
  const is_opus = ({ line }: Record<string, unknown>) => line === 'opus';
  return [...models.filter(is_opus), ...models.filter((model) => !is_opus(model))].map((model) => {
    const effort = is_record(model.capabilities) ? model.capabilities.effort : null;
    return {
      model_id: model.id,
      display_name: typeof model.display_name === 'string' ? model.display_name : model.id,
      reasoning_effort_options: EFFORTS.filter(
        (level) =>
          is_record(effort) && is_record(effort[level]) && effort[level].supported === true,
      ),
      default_reasoning_effort: null,
    };
  });
}
