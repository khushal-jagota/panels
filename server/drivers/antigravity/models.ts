import type { OfferedModel } from '../../agent_sign_ins/contracts.ts';

const THREE = ['low', 'medium', 'high'];
const FOUR = [...THREE, 'xhigh'];
/** What agy 1.6.4 offers with a Gemini key, in its own order. */
const MODELS: readonly (readonly [string, string, readonly string[]])[] = [
  ['gemini-4-neon', 'Gemini 4 Neon', FOUR],
  ['gemini-4-carbon', 'Gemini 4 Carbon', THREE],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', FOUR],
  ['gemini-4-argon', 'Gemini 4 Argon', THREE],
  ['gemini-3.8-flash', 'Gemini 3.8 Flash', THREE],
  ['gemini-3.7-flash', 'Gemini 3.7 Flash', THREE],
  ['gemini-3.6-flash', 'Gemini 3.6 Flash', THREE],
  ['gemini-3.1-pro', 'Gemini 3.1 Pro', ['low', 'high']],
];

/** Fixed: the list of Google also has models that agy does not run, and no thinking levels. */
export const antigravity_offered_models = (): readonly OfferedModel[] =>
  MODELS.map(([model_id, display_name, reasoning_effort_options]) => ({
    model_id,
    display_name,
    reasoning_effort_options,
    default_reasoning_effort: null,
  }));
