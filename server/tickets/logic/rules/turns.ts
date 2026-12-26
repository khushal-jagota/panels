export interface TurnFacts {
  readonly awaits_worker_brief_review: boolean;
  readonly is_terminal: boolean;
  readonly is_archived: boolean;
  readonly is_backlogged: boolean;
  readonly is_blocked: boolean;
}
export type TurnRefusal =
  | 'ticket_is_archived'
  | 'brief_awaits_decision'
  | 'ticket_is_done'
  | 'ticket_is_backlogged'
  | 'ticket_is_blocked';

export const TURN_REFUSAL_TEXT: Readonly<Record<TurnRefusal, string>> = {
  ticket_is_archived: 'is archived with its Manager',
  brief_awaits_decision: 'needs a decision on the Brief from another Worker before its first turn',
  ticket_is_done: 'is Done',
  ticket_is_backlogged: 'is in the backlog',
  ticket_is_blocked: 'is blocked',
};

export function may_start_turn(facts: TurnFacts, supervises: boolean): TurnRefusal | null {
  if (facts.is_archived) return 'ticket_is_archived';
  // A message can start a turn without a step. It cannot replace the first review.
  if (facts.awaits_worker_brief_review) return 'brief_awaits_decision';
  if (supervises) return null;
  if (facts.is_terminal) return 'ticket_is_done';
  if (facts.is_backlogged) return 'ticket_is_backlogged';
  if (facts.is_blocked) return 'ticket_is_blocked';
  return null;
}

export type TicketChange =
  | 'send_back'
  | 'done'
  | 'restart_worker'
  | 'move'
  | 'delete'
  | 'backlog'
  | 'block'
  | 'accept'
  | 'ceiling_edit'
  | 'holder_edit';

/**
 * An accept must let the turn finish, because an auto-accept runs inside the Worker's own turn.
 */
const STOPS_LIVE_TURN: Readonly<Record<TicketChange, boolean>> = {
  send_back: true,
  done: true,
  restart_worker: true,
  move: true,
  delete: true,
  backlog: false,
  block: false,
  accept: false,
  ceiling_edit: false,
  holder_edit: false,
};

export function stops_live_turn(change: TicketChange): boolean {
  return STOPS_LIVE_TURN[change];
}
