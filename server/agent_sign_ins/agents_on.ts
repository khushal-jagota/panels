import type { ReadSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { agentReviewerChoice } from '../shared/agentReviewer.ts';

/**
 * The agents that work on this machine now: the chosen agent of its Ticket, Manager or The Boss, the
 * agent that reviews the open proposal of its Ticket, and each agent whose process the home started
 * there and did not stop.
 */
export function agents_on(sql: ReadSql, machine_id: string): ReadonlySet<string> {
  const working = sql.all<{ account_id: string | null }>(
    `SELECT employee_account_id AS account_id FROM tickets WHERE machine_id=?
     UNION
     SELECT m.manager_account_id FROM managers m
       JOIN agents a ON a.agent_key='manager_'||m.id WHERE a.machine_id=?
     UNION
     SELECT c.account_id FROM machine_runs r JOIN conversations c USING(conversation_id)
       WHERE r.machine_id=? AND r.stop_state NOT IN ('stopping','closed')`,
    [machine_id, machine_id, machine_id],
  );
  const reviews = sql.all<{ stage: string; stage_reviewers: string }>(
    'SELECT stage,stage_reviewers FROM tickets WHERE machine_id=? AND pending_proposal IS NOT NULL',
    [machine_id],
  );
  const reviewers = reviews.flatMap(({ stage, stage_reviewers }) => {
    const reviewer = (JSON.parse(stage_reviewers) as Record<string, Principal | null>)[stage];
    const id = reviewer?.kind === 'agent' ? agentReviewerChoice(reviewer.id)?.account_id : null;
    return id ? [id] : [];
  });
  return new Set([
    ...working.flatMap(({ account_id }) => (account_id ? [account_id] : [])),
    ...reviewers,
  ]);
}
