import type { Principal } from '../../core/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { approvalEndsTicket, approvalLabel } from './status_presentation.ts';
import { agentApprovalLabel } from './agent_status_words.ts';

export type PendingCeilingIntent = 'scope' | 'approve';

export function pendingCeilingApproves(
  lifecycle: { stageOrder: readonly string[] } | null,
  pendingStage: string,
  savedCeiling: string | null,
  selectedCeiling: string | null,
  ceilingTouched: boolean,
  intent: PendingCeilingIntent,
): boolean {
  if (!lifecycle || !selectedCeiling) return false;
  const selected = lifecycle.stageOrder.indexOf(selectedCeiling);
  const waiting = lifecycle.stageOrder.indexOf(pendingStage);
  if (selected < 0 || waiting < 0 || selected <= waiting) return false;
  return (
    intent === 'approve' ||
    (ceilingTouched && selected > lifecycle.stageOrder.indexOf(savedCeiling ?? ''))
  );
}

export function reviewChoices(ticket: Ticket, reader: Principal) {
  const stageOrder = ticket.workflow.stages.map((s) => s.id);
  const start = stageOrder.indexOf(ticket.stage);
  const approves = (stage: string, intent: PendingCeilingIntent) =>
    pendingCeilingApproves({ stageOrder }, ticket.stage, ticket.ceiling, stage, true, intent);
  const note = ['owner', 'chief', 'manager', 'reviewer'].includes(reader.kind)
    ? ticket.workflow.stages[start]
    : undefined;
  const receipt = reader.kind === 'owner' ? approvalLabel : agentApprovalLabel;
  return {
    /** What the last Reviewer asked the one of this stage to check. No Worker reads it. */
    review_note: note?.review_note ?? null,
    /** Null for the User. */
    review_note_by: note?.review_note_by ?? null,
    review_choices: stageOrder.slice(start).map((stage) => ({
      stage,
      approve: approves(stage, 'approve'),
      scope: approves(stage, 'scope'),
    })),
    approval_labels: Object.fromEntries(
      Object.entries(ticket.field_approvals).map(([field, approval]) => [
        field,
        receipt(
          approval,
          ticket.workflow.stages.some(
            (s) => s.gating_field === field && approvalEndsTicket(ticket.workflow.stages, s.id),
          ),
        ),
      ]),
    ),
  };
}

export type ReviewChoices = ReturnType<typeof reviewChoices>;
