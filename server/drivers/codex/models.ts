import type { SelectionTransitionInput, SelectionTransitionPlan } from '../core/selection.ts';

/**
 * Codex pins a thread's reasoning effort when the thread starts or resumes. A turn that names
 * another effort runs on the pinned one, so an effort change needs a fresh child, which resumes
 * the thread on the new effort. A model change applies to the next turn.
 */
export function codex_selection_transition(
  input: SelectionTransitionInput,
): SelectionTransitionPlan {
  return input.target.reasoning_effort === input.current.reasoning_effort
    ? { type: 'apply_on_next_turn' }
    : { type: 'restart_session' };
}
