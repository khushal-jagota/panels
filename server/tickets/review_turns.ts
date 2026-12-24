/**
 * The end of a turn of an agent that reviews. The conversation record calls this in the write that
 * saves the turn's state, next to `report_ticket_turns`. An agent decides in the turn that its
 * review started. If that turn is over and the review still waits for it, nobody else would decide,
 * so the Ticket's supervisor takes the review with the reason. After a server restart the agent
 * gets the review again.
 */
import type { TransactionSql } from '../core/database/contracts.ts';
import type { LifecycleTransition } from '../conversation/record/lifecycle.ts';
import { canonical_principal } from '../agent_identity/data.ts';
import { recipient_lifecycle } from '../message_delivery/data/lifecycles.ts';
import { review_reached_agent, review_again } from '../needs/data.ts';
import { apply } from './core/apply.ts';
import { reviewedStage } from '../shared/agentReviewer.ts';
import { continues_on_newer_model, last_turn_error } from './turn_reports.ts';

export function report_review_turns(
  tx: TransactionSql,
  { conversation_id }: LifecycleTransition,
  now: number,
): void {
  const reviewer = canonical_principal(tx, conversation_id);
  if (reviewer?.kind !== 'reviewer' || !review_reached_agent(tx, reviewer)) return;
  // A delete or a move stops the agent for its own reason.
  if (recipient_lifecycle(tx, reviewer).retiring) return;
  const status = tx.get<{ status: string }>(
    "SELECT status FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_latest_turn WHERE conversation_id=? AND kind='turn' ORDER BY turn_number DESC,identity DESC LIMIT 1",
    [conversation_id],
  )?.status;
  const hand_over = (reason: string) =>
    apply(tx, 'review_handed_over', reviewedStage(reviewer.id).ticket_id, {
      reviewer,
      reason,
      now,
    });
  switch (status) {
    case 'running':
      if (
        tx.get(
          "SELECT 1 FROM conversation_lifecycle_facts WHERE conversation_id=? AND kind='request' AND status='pending'",
          [conversation_id],
        )
      )
        hand_over('It asked a question, and nobody answers one there.');
      return;
    case 'completed':
      return hand_over('It ended its turn without a decision.');
    case 'failed':
      if (!continues_on_newer_model(tx, conversation_id))
        hand_over(`Its turn failed: ${last_turn_error(tx, conversation_id)}`);
      return;
    case 'interrupted':
      return hand_over('Its turn was stopped.');
    case 'unavailable':
      return review_again(tx, reviewer);
    default:
      return;
  }
}
