import {
  ProposalDecidedEventPayload,
  ProposalFiledEventPayload,
} from '../../conversation/events.ts';
import type { Ticket } from '../contracts.ts';

function field_label(ticket: Ticket, field: string): string {
  return ticket.workflow.fields.find((candidate) => candidate.id === field)?.label ?? field;
}

/** The Ticket is as the filing left it: the text waits there, or it was accepted at once. */
export function proposal_filed_event(
  ticket: Ticket,
  filed_stage: string,
): ProposalFiledEventPayload {
  const field =
    ticket.workflow.stages.find((stage) => stage.id === filed_stage)?.gating_field ?? filed_stage;
  const pending = ticket.pending_proposal;
  return new ProposalFiledEventPayload({
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    field_label: field_label(ticket, field),
    text: pending?.field === field ? pending.body : ticket.field_values[field],
  });
}

export function proposal_decided_event(
  ticket: Ticket,
  field: string,
  decision: 'approve' | 'send_back',
): ProposalDecidedEventPayload {
  return new ProposalDecidedEventPayload({
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    field_label: field_label(ticket, field),
    decision,
  });
}
