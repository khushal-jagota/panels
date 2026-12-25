import type { OfferedModel } from '../../agent_sign_ins/contracts.ts';

/** The models of an agent whose company gives no list for a key. The agent has the full list. */
export const offered_models = (models: Readonly<Record<string, string>>): OfferedModel[] =>
  Object.entries(models).map(([model_id, display_name]) => ({
    model_id,
    display_name,
    reasoning_effort_options: [],
    default_reasoning_effort: null,
  }));
