/**
 * The Boss is one fixed row in `managers`, and only the code that serves both kinds reads that row.
 * Everything that says Manager means an ordinary one and reads `ORDINARY_MANAGERS`. SQL that joins
 * `managers` to `agents` spells the prefix of the agent key itself.
 */

/** A machine and a work move name The Boss without an ID. */
export type SupervisorOwner = { kind: 'chief' } | { kind: 'manager'; id: string };
export type Supervisor = { kind: 'chief' | 'manager'; id: string };

export const CHIEF_ID = 'chief';
const AGENT_KEY = 'manager_';
export const CHIEF_AGENT_KEY = AGENT_KEY + CHIEF_ID;
/** True for a row of `conversations` that is or was the conversation of The Boss. */
export const IS_CHIEF_CONVERSATION = `(
  conversation_id IN (SELECT conversation_id FROM agents WHERE agent_key='${CHIEF_AGENT_KEY}')
  OR EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(identity_environment_variables)
                                THEN identity_environment_variables ELSE '[]' END)
    WHERE json_extract(value,'$[0]')='PLAN_ACTOR' AND json_extract(value,'$[1]')='chief'
  ))`;
export const ORDINARY_MANAGERS = `(SELECT * FROM managers WHERE id<>'${CHIEF_ID}')`;

/** A Ticket is archived while its Manager is. The Ticket itself stores nothing about it. */
export const ticket_is_archived = (ticket: string) =>
  `EXISTS(SELECT 1 FROM managers a WHERE a.id=${ticket}.manager_id AND a.archived_at IS NOT NULL)`;

/** The same rule as `review_requests` of a Ticket, for a query that starts at a conversation. */
export const review_takes_questions_of = (conversation: string) =>
  `(EXISTS(SELECT 1 FROM tickets t LEFT JOIN managers p ON p.id=t.manager_id
      WHERE t.conversation_id=${conversation} AND t.stage!='done' AND t.is_backlogged=0
        AND t.integrity_error_reason IS NULL AND coalesce(p.settled,0)=0)
    OR EXISTS(SELECT 1 FROM agents a JOIN managers m ON a.agent_key='${AGENT_KEY}'||m.id
      WHERE a.conversation_id=${conversation} AND m.settled=0))`;

export function manager_agent_key(id: string): string {
  return AGENT_KEY + id;
}
/** The ID of the row in `managers`, of its home and of the Tickets that it supervises. */
export function supervisor_id(owner: SupervisorOwner): string {
  return owner.kind === 'chief' ? CHIEF_ID : owner.id;
}
/** Only for an ID from storage. A request that names a Manager "chief" is refused where it comes in. */
export function supervisor_with_id(id: string): Supervisor {
  return { kind: id === CHIEF_ID ? 'chief' : 'manager', id };
}
export function supervisor_agent_key(owner: SupervisorOwner): string {
  return manager_agent_key(supervisor_id(owner));
}
export function supervisor_of_agent_key(agent_key: string): Supervisor | null {
  return agent_key.startsWith(AGENT_KEY)
    ? supervisor_with_id(agent_key.slice(AGENT_KEY.length))
    : null;
}
/** How a Ticket names its supervisor in answers and in the navigation. The iPhone app reads it. */
export function ticket_manager_fields(id: string): {
  manager_kind: 'chief' | 'manager';
  manager_id: string | null;
} {
  return id === CHIEF_ID
    ? { manager_kind: 'chief', manager_id: null }
    : { manager_kind: 'manager', manager_id: id };
}
