/**
 * The agent key and the ID of The Boss and of each Manager. SQL that joins `managers` to `agents`
 * spells the Manager prefix itself.
 */

/** A machine and a work move name The Boss without an ID. */
export type SupervisorOwner = { kind: 'chief' } | { kind: 'manager'; id: string };
export type Supervisor = { kind: 'chief' | 'manager'; id: string };

const CHIEF_ID = 'chief';
export const CHIEF_AGENT_KEY = 'chief_of_staff';
const MANAGER_AGENT_KEY = 'manager_';

export function manager_agent_key(id: string): string {
  return MANAGER_AGENT_KEY + id;
}
export function supervisor_agent_key(owner: SupervisorOwner): string {
  return owner.kind === 'chief' ? CHIEF_AGENT_KEY : manager_agent_key(owner.id);
}
export function supervisor_of_agent_key(agent_key: string): Supervisor | null {
  if (agent_key === CHIEF_AGENT_KEY) return { kind: 'chief', id: CHIEF_ID };
  return agent_key.startsWith(MANAGER_AGENT_KEY)
    ? { kind: 'manager', id: agent_key.slice(MANAGER_AGENT_KEY.length) }
    : null;
}
/** The ID without its kind, as the home of a supervisor has it. */
export function supervisor_id(owner: SupervisorOwner): string {
  return owner.kind === 'chief' ? CHIEF_ID : owner.id;
}
export function supervisor_with_id(id: string): Supervisor {
  return { kind: id === CHIEF_ID ? 'chief' : 'manager', id };
}
