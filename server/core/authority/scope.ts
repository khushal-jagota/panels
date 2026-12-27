import type { Principal } from '../contracts.ts';

export function scopeOf(actor: Principal) {
  return {
    everything: actor.kind === 'owner' || actor.kind === 'chief',
    manager: actor.kind === 'manager' ? actor.id : null,
    ticket: actor.kind === 'ticket' ? actor.id : null,
  };
}

export function searchScope(actor: Principal) {
  const { everything, manager, ticket } = scopeOf(actor);
  return { chief: everything, managers: everything || manager !== null, manager, ticket };
}
