import { reviewerLabel, type PrincipalValue } from '../../shared/identity.ts';

/** The status words on the screens. Agents read `agent_status_words.ts`. */
export const WORKER_STATUS_LABEL = 'With staff';
export const USER_REVIEW = 'Needs your review';
export const MANAGER_REVIEW = 'Needs Manager review';
export const USER_PERMISSION = 'Needs your permission';
/** The released iPhone app finds a permission request by this exact text. */
export const PERMISSION_WIRE_LABEL = 'Needs User permission';
export const PAIRED = 'With you';
export const BACKLOGGED = 'For later';
export const IDLE = 'Idle';
export const ERRORED = 'Stuck';
export const TURN_FAILED = 'That didn’t work';
export const USER_ANSWER = 'Needs your answer';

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
    method?: string;
    principal?: { kind?: string } | null;
    display_label: string;
    outcome?: 'sent' | 'said_sent';
  },
  ends: boolean,
): string {
  if (approval.outcome) return approval.outcome === 'sent' ? 'You sent it' : 'You said it went out';
  const done =
    approval.method === 'sent_back' ? 'sent it back' : approvalWords(ends).done.toLowerCase();
  switch (approval.principal?.kind) {
    case 'owner':
      return `You ${done}`;
    case 'chief':
      return `The Boss ${done}`;
    case 'manager':
      return `Manager ${done}`;
    default:
      return approval.display_label;
  }
}

// Older servers and protected decision receipts can still supply the former status name.
export function isAgentOwnedStatus(status: string | null | undefined): boolean {
  return status === 'agent_owned' || status === 'agent';
}

export type TicketStatus = 'awaiting_approval' | 'errored' | 'agent_owned' | 'blocked' | 'empty';
export function derive_ticket_status(facts: {
  has_pending_proposal: boolean;
  step_attempt_state: string | null;
  stage_ownership_mode: string | null | undefined;
  has_live_blocker: boolean;
}): TicketStatus {
  if (facts.has_pending_proposal && !facts.has_live_blocker) return 'awaiting_approval';
  if (facts.step_attempt_state === 'errored') return 'errored';
  if (facts.step_attempt_state === 'active') return 'agent_owned';
  if (facts.step_attempt_state === 'waiting' && facts.stage_ownership_mode !== 'user')
    return 'agent_owned';
  if (facts.has_live_blocker) return 'blocked';
  return 'empty';
}

/** One order for Ticket groups on screens and their needs in lists. */
export const NEED_BY_GROUP = {
  awaiting_approval: 'owner_approval',
  awaiting_answer: 'owner_answer',
  assigned: 'owner_stage',
  awaiting_reply: 'owner_reply',
  errored: 'errored',
  status_awaiting_approval: 'agent_approval',
  agent: 'working',
  empty: 'ready',
  blocked: 'blocked',
  backlog: 'backlog',
  done: 'done',
} as const;
export type TicketGroup = keyof typeof NEED_BY_GROUP;
export const TICKET_GROUPS = Object.keys(NEED_BY_GROUP) as TicketGroup[];
export type AgentState = 'idle' | 'setting_up' | 'working' | 'running_command' | 'errored';
export interface TicketPresentation {
  group: TicketGroup;
  awaiting_approval: boolean;
  awaiting_agent_approval: boolean;
  assigned: boolean;
  agent_state: AgentState;
}

type Facts = Record<string, any>;
/** Old records only say `done`. */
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
    review_proposal: parked && owner && !parentSettled,
    review_messages: available && !parentSettled,
    review_requests: active && !parentSettled,
    deferred_proposal: deferred && owner && !parentSettled && value.proposal_field != null,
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
export function supervisor_agent_state(
  activity: 'starting' | 'working' | 'waiting_for_you' | 'background' | 'idle' | 'failed',
): AgentState {
  if (activity === 'failed') return 'errored';
  return activity === 'idle' ? 'idle' : 'working';
}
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

/** A review that does not wait for the User. */
export function staffReviewLabel(holder?: PrincipalValue | null): string {
  return holder?.kind === 'agent' ? `${reviewerLabel(holder)} review` : MANAGER_REVIEW;
}

/** The label that the server sends. A screen reads a waiting request with `waitingRequestLabel`. */
export function currentStageLabel(
  facts: Pick<TicketPresentation, 'group' | 'agent_state'>,
  backlogged: boolean,
  questionKind?: string,
  holder?: PrincipalValue | null,
): string {
  if (backlogged) return BACKLOGGED;
  switch (facts.group) {
    case 'awaiting_approval':
      return USER_REVIEW;
    case 'status_awaiting_approval':
      return staffReviewLabel(holder);
    case 'awaiting_answer':
      return questionKind === 'permission' ? PERMISSION_WIRE_LABEL : USER_ANSWER;
    case 'blocked':
      return 'Blocked';
    case 'errored':
      return ERRORED;
    case 'assigned':
      return PAIRED;
  }
  if (facts.agent_state === 'setting_up') return 'Setting up';
  if (facts.agent_state === 'running_command') return 'Running command';
  return facts.agent_state === 'working' ? 'Working' : IDLE;
}

export function waitingRequestLabel(sent: string | undefined): string {
  return sent === PERMISSION_WIRE_LABEL ? USER_PERMISSION : USER_ANSWER;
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
