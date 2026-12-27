import { createHash } from 'node:crypto';
import { activity_holds_work } from '../conversation/activity.ts';
import { current_attention } from '../conversation/publication/attention.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { CHIEF_ID, ORDINARY_MANAGERS } from '../managers/supervisors.ts';

interface Candidate {
  kind: 'ticket' | 'manager';
  id: string;
  title: string;
  manager_id: string;
  recap: string;
  stage: string | null;
  deadline: string | null;
  reviewer: string | null;
  attempt: number | null;
  state: string | null;
  conversation_id: string | null;
  idle_since: number;
}

// A reply can change the evidence without resetting the idle clock of the agent.
const CANDIDATES = `
WITH agents_to_check AS (
  SELECT 'ticket' AS kind,t.id,t.title,t.manager_id,t.recap,t.stage,t.deadline,
    CASE WHEN t.pending_proposal IS NOT NULL THEN json_extract(t.ceiling_holder,'$.kind') END AS reviewer,
    s.attempt_id AS attempt,s.state,t.conversation_id,
    max(t.created_at,coalesce(t.recap_updated_at,0),coalesce(s.updated_at,0)) AS changed
  FROM tickets t JOIN managers m ON m.id=t.manager_id
    LEFT JOIN ticket_step_attempts s ON s.ticket_id=t.id AND s.state!='closed'
  WHERE (@chief OR t.manager_id=@actor) AND m.archived_at IS NULL
    AND t.stage!='done' AND t.is_backlogged=0 AND t.move_id IS NULL
    AND (s.state IS NULL OR s.state!='active')
    AND NOT EXISTS (SELECT 1 FROM command_runs r WHERE r.ticket_id=t.id AND r.ended_at_ms IS NULL)
  UNION ALL
  SELECT 'manager',m.id,m.title,'${CHIEF_ID}',m.recap,NULL,NULL,NULL,NULL,NULL,a.conversation_id,
    coalesce(m.recap_updated_at,m.created_at)
  FROM ${ORDINARY_MANAGERS} m LEFT JOIN agents a ON a.agent_key='manager_'||m.id
  WHERE @chief AND m.settled=0 AND m.archived_at IS NULL
)
SELECT a.*,max(a.changed,coalesce(c.latest_agent_activity_at,0)) AS idle_since
FROM agents_to_check a LEFT JOIN conversations c ON a.conversation_id=c.conversation_id
WHERE idle_since<=@before AND coalesce(a.reviewer,'')!='owner'
  AND NOT EXISTS (SELECT 1 FROM conversation_background_tasks b WHERE b.conversation_id=c.conversation_id)
  AND NOT EXISTS (SELECT 1 FROM conversation_lifecycle_facts f WHERE f.conversation_id=c.conversation_id
    AND ((f.kind='turn' AND f.status IN ('intent','running','unknown'))
      OR (f.kind='attempt' AND f.status='intent')
      OR (f.kind='request' AND f.status IN ('pending','answering'))))
ORDER BY idle_since,a.kind,a.id`;

// Use the searchable text only. In Manager conversations only the User's prompts are searchable.
function messages(sql: ReadSql, agent: Candidate) {
  if (!agent.conversation_id) return [];
  return sql
    .all<{ sequence: number; at: number; kind: string; sender: string | null; text: string }>(
      `SELECT d.sequence,d.created_at AS at,d.kind,d.sender_kind AS sender,substr(c.body,1,500) AS text
     FROM conversation_search_documents d
     JOIN conversation_search_content c ON c.id=d.id
     JOIN conversation_events e ON e.conversation_id=d.conversation_id AND e.sequence=d.sequence
     WHERE d.conversation_id=? AND (d.kind IN ('agent_message','message_to_owner') OR
       (d.kind='prompt' AND (d.sender_kind='owner' OR (?='ticket' AND d.sender_kind IN ('chief','manager','ticket')))
        AND coalesce(json_extract(e.payload,'$.system_generated'),0)=0))
     ORDER BY d.sequence DESC LIMIT 5`,
      [agent.conversation_id, agent.kind],
    )
    .reverse();
}

// Ticket deadlines accept both calendar dates and ISO week dates.
function deadline_passed(deadline: string | null, now: number) {
  if (!deadline) return false;
  const date = deadline.replaceAll('-', '');
  if (!date.includes('W'))
    return date < new Date(now * 1000).toISOString().slice(0, 10).replaceAll('-', '');
  const january4 = new Date(date.slice(0, 4) + '-01-04T00:00:00Z');
  const weeks = Number(date.slice(5, 7)) - 1;
  const day = Number(date[7] ?? 1);
  january4.setUTCDate(4 - ((january4.getUTCDay() + 6) % 7) + weeks * 7 + day);
  return now >= january4.getTime() / 1000;
}

export function idle_agents(sql: ReadSql, actor: Principal, minutes: number, now: number) {
  if (
    (actor.kind !== 'manager' && actor.kind !== 'chief') ||
    !sql.get('SELECT 1 FROM managers WHERE id=? AND settled=0 AND archived_at IS NULL', [actor.id])
  )
    throw new PlannerError(
      'agent_forbidden',
      'Only an active Manager or The Boss can use idle_agents().',
    );
  const candidates = sql.all<Candidate>(CANDIDATES, {
    chief: Number(actor.kind === 'chief'),
    actor: actor.id,
    before: now - minutes * 60,
  });
  const attention = current_attention(
    sql,
    candidates.flatMap((a) => (a.conversation_id ? [a.conversation_id] : [])),
  );
  return candidates.flatMap((agent) => {
    const active = agent.conversation_id && attention.get(agent.conversation_id);
    if (
      active &&
      (activity_holds_work(active.activity) || active.awaiting_answer || active.review_ask)
    )
      return [];
    const needs = sql
      .all<{ kind: string; created_at: number; not_before: number | null }>(
        `SELECT kind,created_at,not_before FROM needs WHERE recipient_kind=? AND recipient_id=?
        AND state='open' ORDER BY created_at DESC,need_key LIMIT 5`,
        [agent.kind, agent.id],
      )
      .map((need) => ({ ...need, due: need.not_before === null || need.not_before <= now }));
    const recent = messages(sql, agent);
    const overdue = deadline_passed(agent.deadline, now);
    const facts = {
      kind: agent.kind,
      id: agent.id,
      title: agent.title,
      manager_id: agent.manager_id,
      stage: agent.stage,
      reviewer: agent.reviewer,
      state: agent.state,
      idle_since: agent.idle_since,
      deadline: agent.deadline,
      overdue,
      recap: agent.recap,
      needs,
      messages: recent,
    };
    const key = createHash('sha256')
      .update(JSON.stringify([facts, agent.attempt, agent.conversation_id]))
      .digest('base64url');
    const evidence = [
      overdue ? 'Deadline passed on ' + agent.deadline + '.' : '',
      agent.recap || agent.state || 'No recap.',
      recent.at(-1)?.text,
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 500);
    return [{ ...facts, key, evidence }];
  });
}
