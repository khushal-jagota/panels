import { CHIEF_ID } from '../../managers/supervisors.ts';
import { PlannerError, legacyActor } from '../contracts.ts';
import type { Principal } from '../contracts.ts';
import type { ReadSql as AuthoritySql } from '../database/index.ts';
import { standsAbove, type Target } from './logic.ts';
import { searchScope } from './scope.ts';
export type { AuthoritySql, Target };

/** The ordinary Manager of this Ticket. Null for The Boss, who stands above every Ticket anyway. */
export function supervisor(sql: AuthoritySql, id: string): string | null {
  return (
    sql.get<{ manager_id: string }>(
      `SELECT manager_id FROM tickets WHERE id=? AND manager_id<>'${CHIEF_ID}'`,
      [id],
    )?.manager_id ?? null
  );
}
export function refuse(caller: Principal, target: Target): never {
  const subject =
    target.kind === 'work' ? target.owner : target.kind === 'author' ? target.author : target;
  throw new PlannerError(
    'agent_forbidden',
    'this principal does not stand above what it asked to act on',
    {
      actor: legacyActor(caller),
      principal_kind: caller.kind,
      principal_id: caller.id,
      target_kind: subject.kind,
      target_id: subject.id,
      target_fields: [],
    },
  );
}
export function isAbove(sql: AuthoritySql, caller: Principal, target: Target): boolean {
  return standsAbove(caller, target, (id) => supervisor(sql, id));
}
/** The conversations of one Ticket, Manager or The Boss, as the search shows them. */
export function searchesConversationsOf(sql: AuthoritySql, caller: Principal, id: string): boolean {
  const { chief, manager } = searchScope(caller);
  return chief || (manager !== null && (id === manager || supervisor(sql, id) === manager));
}
export function requireAbove(sql: AuthoritySql, caller: Principal, target: Target): void {
  if (!isAbove(sql, caller, target)) refuse(caller, target);
}
