import type { EffortLevel } from '@anthropic-ai/claude-agent-sdk';
import type { OfferedModel } from '../../shared/cloud.ts';
import { is_record } from '../../core/records.ts';
import type { BackendCapabilities } from '../core/capabilities.ts';
import type { SelectionTransitionInput, SelectionTransitionPlan } from '../core/selection.ts';

export const CLAUDE_CAPABILITIES: BackendCapabilities = {
  sessions: {
    supportsModelSwitchInSession: false,
    fixesAccessAtStart: true,
    changesAccessWhileRunning: true,
    startsWithFullAccessUnlessTold: true,
  },
  turns: { supportsActiveSteering: true, wakesOnBackgroundCompletion: true },
};

const LIVE_REASONING_EFFORTS: ReadonlySet<string> = new Set([
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] satisfies readonly EffortLevel[]);
export function is_live_reasoning_effort(value: string): value is EffortLevel {
  return LIVE_REASONING_EFFORTS.has(value);
}
/**
 * Claude takes its model only when the child starts, but applies a live effort change inside the
 * session.
 */
export function claude_selection_transition(
  input: SelectionTransitionInput,
): SelectionTransitionPlan {
  if (
    input.current.model !== input.target.model &&
    !input.session_capabilities.sessions.supportsModelSwitchInSession
  )
    return { type: 'restart_session' };
  const effort = input.target.reasoning_effort;
  // A live reset returns to the model default, not the user's settings, so clearing restarts.
  if (
    effort !== input.current.reasoning_effort &&
    (effort === null || !is_live_reasoning_effort(effort))
  )
    return { type: 'restart_session' };
  return { type: 'apply_on_next_turn' };
}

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
      reasoning_effort_options: [...LIVE_REASONING_EFFORTS].filter(
        (level) =>
          is_record(effort) && is_record(effort[level]) && effort[level].supported === true,
      ),
      default_reasoning_effort: null,
    };
  });
}
