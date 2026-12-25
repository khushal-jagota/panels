import type { RequestContext } from '../../core/contracts.ts';
import type { ToolEffect } from '../../shared/connections.ts';

/** One use of the login of one account. Only the permission module makes it. */
declare const permit_mark: unique symbol;
export interface Permit {
  readonly [permit_mark]: true;
}
export interface PermissionAction {
  readonly tool: string;
  readonly description: string;
  readonly effect: ToolEffect;
}
export interface PermissionRequest {
  readonly ctx: RequestContext;
  readonly account_id: string;
  readonly actions: readonly PermissionAction[];
  /** What the card shows. */
  readonly input: Record<string, unknown>;
  readonly after_allow: 'home_does_it' | 'agent_repeats_it';
}
export type Permission =
  | { readonly state: 'run'; readonly permit: Permit }
  | { readonly state: 'blocked'; readonly reason: string }
  | { readonly state: 'waiting'; readonly card_id: string };
