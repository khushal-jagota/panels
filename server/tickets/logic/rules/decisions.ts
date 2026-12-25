import { run_proposal_checks } from './proposal_checks.ts';
import { OWNER, legacyActor, PlannerError, type Principal } from '../../../core/contracts.ts';
import { MAX_REPAIRS, type WorkflowDefinition } from '../../../worker_types/contracts.ts';
import type { ProposalCommandRun, Ticket, TicketFieldApproval } from '../../contracts.ts';
import * as admission from '../admission.ts';
import { with_review_note } from '../review_questions.ts';
import { same_principal } from '../review_transfer.ts';
import * as stages from './stages.ts';
import { approval_onward, stage_reviewer } from './review.ts';
import {
  add_round,
  add_stages_after_fail,
  is_ended_round,
  is_failed,
  is_sent_back,
  rounds_of,
} from './rounds.ts';
import { review_plan, shortcut } from './review_plan.ts';
export type Decision = Pick<
  Ticket,
  | 'field_values'
  | 'field_approvals'
  | 'pending_proposal'
  | 'stage'
  | 'stage_reviewers'
  | 'ceiling'
  | 'ceiling_holder'
>;
export function from_ticket(ticket: Ticket): Decision {
  return {
    field_values: { ...ticket.field_values },
    field_approvals: { ...ticket.field_approvals },
    pending_proposal: ticket.pending_proposal,
    stage: ticket.stage,
    stage_reviewers: ticket.stage_reviewers,
    ceiling: ticket.ceiling,
    ceiling_holder: ticket.ceiling_holder,
  };
}
export function check_agent_proposal(
  stage: string,
  field: string,
  {
    worker_type_definition: d,
  }: {
    worker_type_definition: WorkflowDefinition;
  },
): void {
  const s = stages.stage_definition(d, stage);
  if (s.is_terminal)
    throw new PlannerError('validation', 'no proposals on a terminal ticket', { stage });
  if (s.gating_field === null)
    throw new PlannerError('validation', 'ticket stage has no proposal field', { stage });
  if (field !== s.gating_field)
    throw new PlannerError('validation', 'agents may propose only the current gating field', {
      field,
      gating_field: s.gating_field,
      stage,
    });
}
type Definition = {
  worker_type_definition: WorkflowDefinition;
};
function accept_gating(
  ticket: Ticket,
  field: string,
  body: string,
  next_ceiling: string | null,
  next_holder: Principal | null,
  d: WorkflowDefinition,
  approval: TicketFieldApproval | null = null,
): Decision {
  const target = stages.advance_target(d, ticket.stage);
  if (target === null) throw new PlannerError('validation', 'stage has no advance target');
  const plan = { ...ticket.stage_reviewers };
  delete plan[ticket.stage];
  const approvals = { ...ticket.field_approvals };
  delete approvals[field];
  if (approval !== null) approvals[field] = approval;
  return {
    ...from_ticket(ticket),
    field_values: { ...ticket.field_values, [field]: body },
    field_approvals: approvals,
    pending_proposal: null,
    stage: target,
    ...review_plan(
      d,
      target,
      next_ceiling === null ? plan : shortcut(d, target, plan, next_ceiling, next_holder!),
    ),
  };
}
export function decide_file_proposal(
  ticket: Ticket,
  o: Definition & {
    body: string;
    principal: Principal;
    now: number;
    command_run?: ProposalCommandRun;
  },
): Decision {
  const field = stages.gating_field(o.worker_type_definition, ticket.stage);
  if (field === null) throw new PlannerError('validation', 'ticket stage has no proposal field');
  check_agent_proposal(ticket.stage, field, o);
  run_proposal_checks({ ticket, field, body: o.body });
  if (ticket.stage_reviewers[ticket.stage] === null)
    return accept_gating(ticket, field, o.body, null, null, o.worker_type_definition, {
      method: 'auto_accept',
      principal: null,
      display_label: 'Auto-accepted',
    });
  return {
    ...from_ticket(ticket),
    pending_proposal: {
      field,
      body: o.body,
      // A command's output is filed under the Ticket's identity, but the command proposed it.
      proposed_by: o.command_run ? 'command' : legacyActor(o.principal),
      created_at: o.now,
      ...(o.command_run ? { command_run: o.command_run } : {}),
    },
  };
}
function pending(ticket: Ticket, field: string, d: WorkflowDefinition) {
  if (ticket.pending_proposal === null)
    throw new PlannerError('not_found', 'no pending proposal', { ticket_id: ticket.id });
  if (field !== ticket.pending_proposal.field || field !== stages.gating_field(d, ticket.stage))
    throw new PlannerError('validation', 'proposal field is not the current gate', { field });
  return ticket.pending_proposal;
}
export function decide_accept(
  ticket: Ticket,
  o: Definition & {
    field: string;
    next_ceiling: string | null;
    next_holder: Principal | null;
    approval: TicketFieldApproval;
  },
): Decision {
  const proposal = pending(ticket, o.field, o.worker_type_definition);
  if (o.next_ceiling === null && o.next_holder === null)
    return accept_gating(
      ticket,
      o.field,
      proposal.body,
      null,
      null,
      o.worker_type_definition,
      o.approval,
    );
  const onward = approval_onward({
    stage: ticket.stage,
    holder: ticket.ceiling_holder,
    stage_reviewers: ticket.stage_reviewers,
    manager_id: ticket.manager_id,
    next_ceiling: o.next_ceiling,
    next_holder: o.next_holder,
    workflow: o.worker_type_definition,
  });
  return accept_gating(
    ticket,
    o.field,
    proposal.body,
    onward.ceiling,
    onward.ceiling_holder,
    o.worker_type_definition,
    o.approval,
  );
}
function require_field(d: WorkflowDefinition, field: string): void {
  if (!d.fields.some((f) => f.id === field))
    throw new PlannerError('validation', 'unknown ticket field', { field });
}
export function decide_edit_settled_field(
  ticket: Ticket,
  o: Definition & {
    field: string;
    new_body: string;
    replaced_body: string | undefined;
  },
): Decision {
  admission.validate_body(o.new_body, 'field value');
  require_field(o.worker_type_definition, o.field);
  if (ticket.field_values[o.field] === undefined)
    throw new PlannerError(
      'validation',
      'field has no settled value to edit; a Stage still waiting for its answer is completed, not edited',
      { field: o.field },
    );
  if (!stages.field_is_passed(o.field, ticket.stage, o))
    throw new PlannerError('validation', 'field is not yet passed', { field: o.field });
  if (is_ended_round(ticket, o.field))
    throw new PlannerError(
      'validation',
      is_sent_back(ticket, o.field)
        ? 'This proposal was sent back, so its text stays as it was.'
        : 'This is the record of a failed command, so its text stays as it was.',
      { field: o.field },
    );
  if (o.replaced_body === undefined)
    throw new PlannerError('validation', 'a field edit must send the text it replaces', {
      field: o.field,
      missing: ['replaced_field_values'],
    });
  if (o.replaced_body !== ticket.field_values[o.field])
    throw new PlannerError('validation', 'the field changed since you read it; read it again', {
      field: o.field,
    });
  const approvals = { ...ticket.field_approvals };
  if (ticket.field_values[o.field] !== o.new_body) delete approvals[o.field];
  return {
    ...from_ticket(ticket),
    field_values: { ...ticket.field_values, [o.field]: o.new_body },
    field_approvals: approvals,
  };
}
/** The Ticket with the new round in its workflow, and the decision that moves it there. */
export function decide_reject(
  ticket: Ticket,
  o: Definition & {
    principal: Principal;
    has_attachments?: boolean;
    approval: TicketFieldApproval;
  },
): { planned: Ticket; decision: Decision } {
  if (ticket.step_attempt?.state === 'active')
    throw new PlannerError(
      'already_running',
      'the ticket worker is already revising this proposal',
    );
  const stage = stages.stage_definition(o.worker_type_definition, ticket.stage);
  if (stage.is_terminal)
    throw new PlannerError('validation', 'terminal tickets cannot be rejected');
  const field = stage.gating_field;
  if (field === null) throw new PlannerError('validation', 'ticket has no approval item to reject');
  const proposal = pending(ticket, field, o.worker_type_definition);
  if (o.has_attachments && stage.ownership_mode === 'command')
    throw new PlannerError('validation', 'A command gets only the text, not files.');
  const round = add_round(ticket.workflow, ticket.stage);
  const { [ticket.stage]: reviewer, ...ahead } = ticket.stage_reviewers;
  const next_reviewer = same_principal(o.principal, OWNER) ? OWNER : reviewer!;
  // The User's note is for one Reviewer, so it ends when the User takes the review.
  const workflow = same_principal(next_reviewer, reviewer!)
    ? round.workflow
    : with_review_note(round.workflow, round.stage, '');
  return {
    planned: { ...ticket, workflow },
    decision: {
      ...from_ticket(ticket),
      field_values: { ...ticket.field_values, [field]: proposal.body },
      field_approvals: { ...ticket.field_approvals, [field]: o.approval },
      pending_proposal: null,
      stage: round.stage,
      ...review_plan(workflow, round.stage, { ...ahead, [round.stage]: next_reviewer }),
    },
  };
}
/** The stages after a failed command, or null when the Ticket must stop. */
export function decide_after_fail(
  ticket: Ticket,
  body: string,
): { planned: Ticket; decision: Decision } | null {
  const stage = stages.stage_definition(ticket.workflow, ticket.stage);
  const fails = rounds_of(ticket.workflow, stage).filter((s) => is_failed(ticket, s.gating_field!));
  if (!stage.after_fail || fails.length >= MAX_REPAIRS) return null;
  const { workflow, added, round } = add_stages_after_fail(
    ticket.workflow,
    stage.id,
    stage.after_fail,
  );
  const { [stage.id]: reviewer, ...ahead } = ticket.stage_reviewers;
  const reviewers = Object.fromEntries(
    added.map((s) => [s.id, stage_reviewer(s.reviewer ?? 'none', ticket.manager_id)]),
  );
  const field = stage.gating_field!;
  return {
    planned: { ...ticket, workflow },
    decision: {
      ...from_ticket(ticket),
      field_values: { ...ticket.field_values, [field]: body },
      field_approvals: {
        ...ticket.field_approvals,
        [field]: { method: 'failed', principal: null, display_label: 'Failed' },
      },
      stage: added[0]!.id,
      ...review_plan(workflow, added[0]!.id, { ...ahead, ...reviewers, [round]: reviewer! }),
    },
  };
}
