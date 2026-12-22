/** Shared human wording for the canonical Ticket status. */
export const WORKER_STATUS_LABEL = 'Staff owned';
export const USER_REVIEW = 'Needs User review';
export const MANAGER_REVIEW = 'Needs Manager review';
export const USER_ANSWER = 'Needs User answer';

/**
 * An approval moves a Ticket one stage, so it ends the Ticket only when the next stage is
 * terminal. A later stage with no Reviewer still runs, so the reviews chosen do not matter.
 */
export function approvalEndsTicket(
  stages: readonly { id: string; is_terminal: boolean }[],
  stage: string,
): boolean {
  const at = stages.findIndex((s) => s.id === stage);
  return at >= 0 && stages[at + 1]?.is_terminal === true;
}

/** The words for an approval, before and after it. */
export function approvalWords(ends: boolean) {
  return ends
    ? { action: 'Finish', done: 'Finished', noun: 'Finish' }
    : { action: 'Approve', done: 'Approved', noun: 'Approval' };
}

/** Old receipts keep the role labels that were current when the decision was made. */
export function approvalLabel(
  approval: {
    principal?: { kind?: string } | null;
    display_label: string;
  },
  ends: boolean,
): string {
  const { done } = approvalWords(ends);
  switch (approval.principal?.kind) {
    case 'owner':
      return `${done} by User`;
    case 'chief':
      return `${done} by The Boss`;
    case 'manager':
      return `${done} by Manager`;
    default:
      return approval.display_label;
  }
}

// Older servers and protected decision receipts can still supply the former name.
export function isAgentOwnedStatus(status: string | null | undefined): boolean {
  return status === 'agent_owned' || status === 'agent';
}

export function ticketStatusLabel(status: string, reviewer?: string): string {
  if (status === 'awaiting_approval' && reviewer)
    return reviewer === 'owner' ? USER_REVIEW : MANAGER_REVIEW;
  if (isAgentOwnedStatus(status)) return WORKER_STATUS_LABEL;
  const text = String(status).replace(/_/g, ' ');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

export type TicketStatus = 'awaiting_approval' | 'errored' | 'agent_owned' | 'blocked' | 'empty';
/**
 * The one derivation of a Ticket's status from its stored facts. Every reader calls it: the
 * Ticket read, the navigation record and notifications. A live blocker outranks a parked
 * proposal, which waits until the blockers are done. A parked proposal outranks an errored
 * Step Attempt.
 */
export function derive_ticket_status(facts: {
  has_pending_proposal: boolean;
  /** The state of the open Step Attempt, or null. */
  step_attempt_state: string | null;
  /** The current stage's ownership mode. A Paired stage waits for collaboration after its opener. */
  stage_ownership_mode: string | null | undefined;
  has_live_blocker: boolean;
}): TicketStatus {
  if (facts.has_pending_proposal && !facts.has_live_blocker) return 'awaiting_approval';
  if (facts.step_attempt_state === 'errored') return 'errored';
  if (facts.step_attempt_state === 'active') return 'agent_owned';
  // A Worker whose turn ended without a proposal still owns its stage's work.
  if (facts.step_attempt_state === 'waiting' && facts.stage_ownership_mode !== 'user')
    return 'agent_owned';
  if (facts.has_live_blocker) return 'blocked';
  return 'empty';
}

/** The groups a Ticket can stand in, in rank order. The server places each Ticket in one. */
export const TICKET_GROUPS = [
  'awaiting_approval',
  'awaiting_answer',
  'assigned',
  'awaiting_reply',
  'errored',
  'backlog',
  'agent',
  'status_awaiting_approval',
  'empty',
  'blocked',
  'done',
] as const;
export type TicketGroup = (typeof TICKET_GROUPS)[number];
export type AgentState = 'idle' | 'setting_up' | 'working' | 'running_command' | 'errored';
/** What the server decides about a Ticket. It goes out with every Ticket, and screens show it. */
export interface TicketPresentation {
  /** Where work lists place the Ticket. An unread message is a row mark there, never a group. */
  group: TicketGroup;
  awaiting_approval: boolean;
  awaiting_agent_approval: boolean;
  assigned: boolean;
  agent_state: AgentState;
}

/** Facts as a Ticket's record and its conversation's attention hold them. */
type Facts = Record<string, any>;
/** A Ticket is terminal at its workflow's last Stage. Old records only say `done`. */
export function ticketIsTerminal(value: Facts): boolean {
  return !!value.terminal || value.stage === 'done';
}
// Final approval can leave the pause in place. Broken records stay active for repair.
export function settled_ticket_group(value: Facts): 'done' | 'backlog' | null {
  if ('integrity_error' in value) return null;
  if (ticketIsTerminal(value)) return 'done';
  return value.is_backlogged ? 'backlog' : null;
}
function ownerHolds(value: Facts): boolean {
  return value.ceiling_holder?.kind === 'owner' && value.ceiling_holder?.id === 'owner';
}
/**
 * A block defers stage work and unread messages. A turn that already started can still
 * ask for an answer. Settling the parent hides conversation items but leaves approvals.
 */
export function ticket_actions(value: Facts, parentSettled: boolean) {
  const active = !('integrity_error' in value) && settled_ticket_group(value) === null;
  const available = active && !value.blocked;
  const deferred = active && !!value.blocked;
  const parked = available && value.ticket_status === 'awaiting_approval';
  const owner = ownerHolds(value);
  const awaiting_agent_approval = parked && !owner;
  return {
    awaiting_approval: parked && owner,
    awaiting_agent_approval,
    assigned: available && value.stage_ownership === 'user' && !awaiting_agent_approval,
    review_messages: available && !parentSettled,
    review_requests: active && !parentSettled,
    deferred_proposal: deferred && owner && value.proposal_field != null,
    deferred_messages: deferred && !parentSettled,
  };
}

function ticket_group(
  value: Facts,
  actions: ReturnType<typeof ticket_actions>,
  awaiting_answer: boolean,
  state: AgentState,
): TicketGroup {
  const settled = settled_ticket_group(value);
  if (settled) return settled;
  if (value.blocked) return 'blocked';
  if ('integrity_error' in value) return 'errored';
  if (actions.awaiting_approval) return 'awaiting_approval';
  if (awaiting_answer) return 'awaiting_answer';
  if (actions.assigned) return 'assigned';
  if (actions.awaiting_agent_approval) return 'status_awaiting_approval';
  // The stage and the Ticket's status decide the group. What the Worker is doing does not.
  if (value.ticket_status === 'errored' || state === 'errored') return 'errored';
  if (value.ticket_status === 'agent_owned') return 'agent';
  if (value.ticket_status === 'empty' && value.gating_field != null) return 'agent';
  return 'empty';
}
/** A command run and a live turn outrank Worker setup, and setup outranks every resting state. */
function agentState(value: Facts, attention: Facts | null): AgentState {
  if ('integrity_error' in value) return 'errored';
  // A command stage's step is its run: its attempt is active from the start to the result.
  if (value.stage_ownership === 'command' && value.ticket_status === 'agent_owned')
    return 'running_command';
  if (attention?.signal?.working) return 'working';
  if (value.worker_setup) return 'setting_up';
  if (value.ticket_status === 'errored') return 'errored';
  if (attention?.last_turn_failed && !ticketIsTerminal(value)) return 'errored';
  return 'idle';
}
/** A Manager's or the Chief's state, from its conversation's activity. */
export function supervisor_agent_state(
  activity: 'starting' | 'working' | 'waiting_for_you' | 'background' | 'idle' | 'failed',
): AgentState {
  if (activity === 'failed') return 'errored';
  return activity === 'idle' ? 'idle' : 'working';
}
/** The primary group and the individual actions can coexist on the same Ticket. */
export function decide_ticket_presentation(
  value: Facts,
  attention: Facts | null,
  parentSettled: boolean,
) {
  const actions = ticket_actions(value, parentSettled);
  const { awaiting_approval, awaiting_agent_approval, assigned } = actions;
  const awaiting_answer = actions.review_requests && !!attention?.awaiting_answer;
  const awaiting_reply = actions.review_messages && !!attention?.signal?.message_for_owner;
  const agent_state = agentState(value, attention);
  const group = ticket_group(value, actions, awaiting_answer, agent_state);
  // An unread message marks a list row. It can be the next need ahead of agent work.
  const need =
    awaiting_reply && !awaiting_approval && !awaiting_answer && !assigned
      ? 'awaiting_reply'
      : group;
  return {
    group,
    need,
    awaiting_approval,
    awaiting_agent_approval,
    assigned,
    awaiting_answer,
    awaiting_reply,
    agent_state,
  };
}

/** The stage header on both clients uses the live group and the Ticket's saved status. */
export function currentStageLabel(
  facts: Pick<TicketPresentation, 'group' | 'agent_state'>,
  backlogged: boolean,
): string {
  if (backlogged) return 'Backlogged';
  switch (facts.group) {
    case 'awaiting_approval':
      return USER_REVIEW;
    case 'status_awaiting_approval':
      return MANAGER_REVIEW;
    case 'awaiting_answer':
      return USER_ANSWER;
    case 'blocked':
      return 'Blocked';
    case 'errored':
      return 'Errored';
    case 'assigned':
      return 'Paired';
  }
  if (facts.agent_state === 'setting_up') return 'Setting up';
  if (facts.agent_state === 'running_command') return 'Running command';
  return facts.agent_state === 'working' ? 'Working' : 'Waiting';
}

export function stageMarkerStatus(group: TicketGroup, status: string) {
  switch (group) {
    case 'awaiting_approval':
    case 'status_awaiting_approval':
      return 'awaiting_approval';
    case 'assigned':
      return 'assigned';
    case 'errored':
      return 'errored';
    case 'agent':
      return 'agent_owned';
    default:
      return status;
  }
}

export function currentStageMark(status: string | null | undefined, proposal: boolean) {
  if (isAgentOwnedStatus(status)) return 'current-running';
  if (status === 'errored') return 'errored';
  if (status === 'assigned') return 'current-assigned';
  if (proposal || status === 'awaiting_approval') return 'current-awaiting-approval';
  return 'current-waiting';
}
