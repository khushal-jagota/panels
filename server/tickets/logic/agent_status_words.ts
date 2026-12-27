import type { PrincipalValue } from '../../shared/identity.ts';
import { approvalWords, isAgentOwnedStatus, staffReviewLabel } from './status_presentation.ts';

/** The words that an agent reads. "Your review" on a screen means the User, not the agent. */
export const AGENT_STATUS_WORDS = {
  worker_owned: 'Worker owned',
  user_review: 'Needs User review',
  manager_review: 'Needs Manager review',
  user_answer: 'Needs User answer',
  paired: 'Paired',
  backlogged: 'Backlogged',
  user_reply: 'Needs User reply',
} as const;

export function ticketStatusLabel(status: string, reviewer?: PrincipalValue | null): string {
  if (status === 'awaiting_approval' && reviewer)
    return reviewer.kind === 'owner' ? AGENT_STATUS_WORDS.user_review : staffReviewLabel(reviewer);
  if (isAgentOwnedStatus(status)) return AGENT_STATUS_WORDS.worker_owned;
  const text = String(status).replace(/_/g, ' ');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

/** Old receipts keep the role labels that were current when the decision was made. */
export function agentApprovalLabel(
  approval: { method?: string; principal?: { kind?: string } | null; display_label: string },
  ends: boolean,
): string {
  const done = approval.method === 'sent_back' ? 'Sent back' : approvalWords(ends).done;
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
