import type { Principal } from '../../core/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { approvalEndsTicket, approvalLabel } from './status_presentation.ts';

export type PendingCeilingIntent = 'scope' | 'approve';

/** A scope edit grants approval only when it raises both stored permission and the
 * waiting boundary. Explicit Approve can approve work under already-higher permission. */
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

/** Compute both possible gestures with the same rule the web picker calls. */
export function reviewChoices(ticket: Ticket, reader: Principal) {
  const stageOrder = ticket.workflow.stages.map((s) => s.id);
  const start = stageOrder.indexOf(ticket.stage);
  const approves = (stage: string, intent: PendingCeilingIntent) =>
    pendingCeilingApproves({ stageOrder }, ticket.stage, ticket.ceiling, stage, true, intent);
  return {
    /** What the User asked the Reviewer of this stage to check. No Worker reads it. */
    review_note: ['owner', 'chief', 'manager'].includes(reader.kind)
      ? (ticket.workflow.stages[start]?.review_note ?? null)
      : null,
    review_choices: stageOrder.slice(start).map((stage) => ({
      stage,
      approve: approves(stage, 'approve'),
      scope: approves(stage, 'scope'),
    })),
    approval_labels: Object.fromEntries(
      Object.entries(ticket.field_approvals).map(([field, approval]) => [
        field,
        approvalLabel(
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
