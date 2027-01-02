/** Shared principal and rejection contracts. */
import type { Asker, Person, Principal } from '../shared/identity.ts';
export type { Asker, Person, Principal };
export type PrincipalKind = Principal['kind'];
export interface RequestContext {
  principal: Principal;
  conversationId: string | null;
}
/** What the home knows about a request. `principal` decides its rights. `who` is its author. */
export interface RequestIdentity extends RequestContext {
  who: Asker;
  /** The person whose message the agent works on. Null if no person wrote to it in this turn. */
  for_whom: Person | null;
}
export const OWNER: Principal = { kind: 'owner', id: 'owner' };
export const CHIEF: Principal = { kind: 'chief', id: 'chief' };
export function legacyActor(principal: Principal): string {
  return principal.kind === 'owner'
    ? 'unattributed'
    : principal.kind === 'ticket'
      ? 'worker'
      : principal.kind;
}
export class PlannerError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  readonly statusCode: number;
  constructor(
    code: string,
    message: string,
    detail: Record<string, unknown> = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'PlannerError';
    this.code = code;
    this.detail = detail;
    this.statusCode =
      (
        {
          not_found: 404,
          diagnostic_expired: 410,
          machine_removed: 410,
          stale_claim: 409,
          revision_conflict: 409,
          already_running: 409,
          page_answered: 409,
          gateway_offline: 503,
          update_in_progress: 503,
          package_list_unavailable: 503,
          server_stopping: 503,
          skill_save_incomplete: 500,
          conversation_save_failed: 503,
          executor_version_refused: 409,
          executor_incarnation_not_current: 409,
        } as Record<string, number>
      )[code] ?? 400;
  }
  toPayload() {
    return { error: { code: this.code, message: this.message, detail: this.detail } };
  }
}
