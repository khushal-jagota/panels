import type { StartRun } from '../../../wire.generated.ts';
import { ASKING_MANAGER_ENV } from '../../../../agent_identity/subagents.ts';

export type SubagentAsker =
  | { readonly kind: 'ticket'; readonly id: string }
  | { readonly kind: 'chief' }
  | { readonly kind: 'manager'; readonly id: string };
export type MachineChildOwner =
  | { readonly kind: 'ticket'; readonly id: string }
  /** An agent that reviews. It works in the Ticket's folder, next to the Worker. */
  | { readonly kind: 'reviewer'; readonly id: string; readonly ticket_id: string }
  /** It works in the folder of the agent that asked for it. */
  | { readonly kind: 'subagent'; readonly id: string; readonly asker: SubagentAsker }
  | { readonly kind: 'chief' }
  | { readonly kind: 'manager'; readonly id: string }
  | { readonly kind: 'conversation'; readonly id: string };

export function child_owner(start: StartRun['resolved_start']): MachineChildOwner {
  const identity = new Map(start.role_materials?.identity_environment_variables ?? []);
  const ticket_id = identity.get('PLAN_TICKET_ID');
  const actor = identity.get('PLAN_ACTOR');
  if (actor === 'reviewer' && ticket_id)
    return { kind: 'reviewer', id: start.conversation_id, ticket_id };
  if (actor === 'subagent') {
    const manager = identity.get(ASKING_MANAGER_ENV);
    return {
      kind: 'subagent',
      id: start.conversation_id,
      asker: ticket_id
        ? { kind: 'ticket', id: ticket_id }
        : manager
          ? { kind: 'manager', id: manager }
          : { kind: 'chief' },
    };
  }
  if (ticket_id) return { kind: 'ticket', id: ticket_id };
  if (actor === 'chief') return { kind: 'chief' };
  const manager_id = identity.get('PLAN_MANAGER_ID');
  if (actor === 'manager' && manager_id) return { kind: 'manager', id: manager_id };
  return { kind: 'conversation', id: start.conversation_id };
}

export function child_owner_start_key(owner: MachineChildOwner): string {
  switch (owner.kind) {
    case 'ticket':
      return owner.id;
    case 'chief':
      return 'chief';
    case 'manager':
      return `manager:${owner.id}`;
    case 'reviewer':
    case 'subagent':
    case 'conversation':
      return `conversation:${owner.id}`;
  }
}

/** The Ticket whose Worker this is. */
export function child_ticket_id(owner: MachineChildOwner): string | null {
  return owner.kind === 'ticket' ? owner.id : null;
}

/** The Ticket whose folder this child works in: its Worker, its sub-agent, or an agent that reviews it. */
export function workspace_ticket_id(owner: MachineChildOwner): string | null {
  if (owner.kind === 'subagent') return child_ticket_id(owner.asker);
  return owner.kind === 'reviewer' ? owner.ticket_id : child_ticket_id(owner);
}
