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
/** Each conversation of The Boss, also those from before a reset. */
export const CHIEF_CONVERSATIONS = `(
  SELECT conversation_id FROM agents
    WHERE agent_key='${CHIEF_AGENT_KEY}' AND conversation_id IS NOT NULL
  UNION
  SELECT conversation_id FROM conversations
    WHERE EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(identity_environment_variables)
                                  THEN identity_environment_variables ELSE '[]' END)
      WHERE json_extract(value,'$[0]')='PLAN_ACTOR' AND json_extract(value,'$[1]')='chief'
    ))`;
export const ORDINARY_MANAGERS = `(SELECT * FROM managers WHERE id<>'${CHIEF_ID}')`;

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
