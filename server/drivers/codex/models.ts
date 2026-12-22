import type { SelectionTransitionInput, SelectionTransitionPlan } from '../core/selection.ts';

/**
 * Codex pins a thread's reasoning effort at start or resume, so an effort change needs a fresh
 * child that resumes the thread.
 */
export function codex_selection_transition(
  input: SelectionTransitionInput,
): SelectionTransitionPlan {
  return input.target.reasoning_effort === input.current.reasoning_effort
    ? { type: 'apply_on_next_turn' }
    : { type: 'restart_session' };
}
