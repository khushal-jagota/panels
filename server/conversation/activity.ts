export const CONVERSATION_ACTIVITIES = [
  'starting',
  'working',
  'waiting_for_you',
  'background',
  'idle',
  'failed',
] as const;
export type ConversationActivity = (typeof CONVERSATION_ACTIVITIES)[number];

export interface ConversationActivityFacts {
  readonly turn_running: boolean;
  readonly open_ask: boolean;
  readonly turn_starting: boolean;
  readonly live_background_task: boolean;
  /** The home watches the checks of a pull request and wakes the agent with the result. */
  readonly waiting_for_checks: boolean;
  /** The newest turn ended as failed, and no work started after it. */
  readonly last_turn_failed: boolean;
}

export function conversation_activity(facts: ConversationActivityFacts): ConversationActivity {
  if (facts.turn_running) return facts.open_ask ? 'waiting_for_you' : 'working';
  if (facts.turn_starting) return 'starting';
  if (facts.live_background_task || facts.waiting_for_checks) return 'background';
  return facts.last_turn_failed ? 'failed' : 'idle';
}

export function activity_holds_work(activity: ConversationActivity): boolean {
  return activity !== 'idle' && activity !== 'failed';
}

/** The publication lists open questions in event order. When one closes, the next takes its place. */
export function shown_question<T extends { kind: 'permission' | 'user_input' }>(
  openQuestions: readonly T[],
): T | null {
  return openQuestions.at(-1) ?? null;
}
