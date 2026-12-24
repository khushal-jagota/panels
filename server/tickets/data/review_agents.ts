import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { AgentToStop } from '../../message_delivery/data/lifecycles.ts';
import { REVIEWER_KEY_PREFIX, reviewer_agent_key } from '../../agent_identity/data.ts';

/** Each agent that has a conversation about a review of this Ticket, in no order. */
export function review_agents(
  sql: ReadSql,
  ticket_id: string,
): (AgentToStop & { kind: 'reviewer'; conversation_id: string })[] {
  return sql
    .all<{ agent_key: string; conversation_id: string }>(
      'SELECT agent_key,conversation_id FROM agents WHERE agent_key GLOB ? AND conversation_id IS NOT NULL',
      [`${reviewer_agent_key(ticket_id)}/*`],
    )
    .map(({ agent_key, conversation_id }) => ({
      kind: 'reviewer',
      id: agent_key.slice(REVIEWER_KEY_PREFIX.length),
      conversation_id,
    }));
}

/** Its conversation stays as a record, but the agent gets a new one if it must review again. */
export function forget_review_agent(tx: TransactionSql, reviewer_id: string): void {
  tx.run('DELETE FROM agents WHERE agent_key=?', [reviewer_agent_key(reviewer_id)]);
}
