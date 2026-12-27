import type { Database } from '../core/database/contracts.ts';
import { hold_agents_that_stop, type AgentToStop } from '../message_delivery/data/lifecycles.ts';
import { review_again } from '../needs/data.ts';
import { stageReviewer } from '../shared/agentReviewer.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { forget_review_agent, review_agents } from '../agent_identity/review_agents.ts';

/**
 * The agents that reviewed this Ticket work in its folder, so they stop before it moves. One that
 * still reviews starts again with the same review, after the release and on the Ticket's machine.
 */
export function restart_review(
  database: Database,
  ticket_id: string,
): { conversation_ids: readonly string[]; release: () => void } {
  return database.write((tx) => {
    const ticket = read_ticket(tx, ticket_id);
    const agents: AgentToStop[] = review_agents(tx, ticket_id);
    const conversation_ids = agents.flatMap(({ conversation_id }) => conversation_id ?? []);
    if (ticket.ceiling_holder.kind !== 'agent') return { conversation_ids, release: () => {} };
    const { id } = stageReviewer(ticket_id, ticket.stage, ticket.ceiling_holder);
    forget_review_agent(tx, id);
    review_again(tx, { id });
    const release = hold_agents_that_stop([{ kind: 'reviewer', id, conversation_id: null }]);
    return { conversation_ids, release };
  });
}
