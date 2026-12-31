/** Shared principal and rejection contracts. */
import type { Principal } from '../shared/identity.ts';
export type { Principal };
export type PrincipalKind = Principal['kind'];
export interface RequestContext {
  principal: Principal;
  conversationId: string | null;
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
export function require_user_or_chief({ kind }: Principal): void {
  if (kind !== 'owner' && kind !== 'chief')
    throw new PlannerError('agent_forbidden', 'Only the User or The Boss can do this.', {
      principal_kind: kind,
    });
}
