/** Adapted from T3 Code b79d277cddaf65858418f29d73b87fcc3d1a19c5
 * (packages/provider-core/src/server/selectionTransition.ts), without create_with_handoff.
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: server/conversation/usage/T3-LICENSE.
 */
import type { BackendCapabilities } from './capabilities.ts';

export interface BackendSelection {
  readonly model: string | null;
  readonly reasoning_effort: string | null;
}
export interface SelectionTransitionInput {
  readonly current: BackendSelection;
  readonly target: BackendSelection;
  readonly session_capabilities: BackendCapabilities;
}
export type SelectionTransitionPlan =
  | { readonly type: 'apply_on_next_turn' }
  | { readonly type: 'restart_session' }
  | { readonly type: 'reject'; readonly reason: string };

/** A running child cannot be told to forget its effort, so a return to the default restarts. */
function clears_effort(input: SelectionTransitionInput): boolean {
  return input.target.reasoning_effort === null && input.current.reasoning_effort !== null;
}
export function turn_scoped_selection_transition(
  input: SelectionTransitionInput,
): SelectionTransitionPlan {
  return clears_effort(input) ? { type: 'restart_session' } : { type: 'apply_on_next_turn' };
}
export function acp_selection_transition(input: SelectionTransitionInput): SelectionTransitionPlan {
  if (clears_effort(input)) return { type: 'restart_session' };
  if (
    input.current.model !== input.target.model &&
    !input.session_capabilities.sessions.supportsModelSwitchInSession
  ) {
    return {
      type: 'reject',
      reason: 'The active ACP session does not expose a model-switch capability.',
    };
  }
  return { type: 'apply_on_next_turn' };
}
/** For an agent that takes its model and effort only at its start. */
export const fixed_selection_transition = ({
  current,
  target,
}: SelectionTransitionInput): SelectionTransitionPlan =>
  current.model === target.model && current.reasoning_effort === target.reasoning_effort
    ? { type: 'apply_on_next_turn' }
    : {
        type: 'reject',
        reason: 'A cloud task keeps its model. Restart the Worker to change it.',
      };
