/** What the saved card and the card that a screen reads have in common. */
export interface AgentCard {
  readonly readiness?: { selectable: boolean };
  readonly installed: boolean;
  readonly identity: { readonly status: string; readonly detail: string | null } | null;
  readonly available_models: readonly {
    readonly model_id: string;
    readonly resolved_model_id?: string | null;
  }[];
  readonly default_model_id?: string | null;
}

/** An unknown sign-in with a reason is a saved login that cannot be confirmed. */
export function agent_needs_sign_in(card: AgentCard): boolean {
  return (
    card.identity?.status === 'unauthenticated' ||
    (card.identity?.status === 'unknown' && !!card.identity.detail)
  );
}
/** The agent can answer. This says nothing about which account is signed in. */
export function agent_is_ready(card: AgentCard): boolean {
  return (
    card.readiness?.selectable ??
    (card.installed &&
      card.identity?.status !== 'unauthenticated' &&
      card.available_models.length > 0)
  );
}
/** Empty: the agent's own default. An agent can name a default that its account cannot use. */
export function first_model(card: AgentCard): string {
  const named = card.default_model_id;
  const listed = card.available_models.some(
    (model) => model.model_id === named || model.resolved_model_id === named,
  );
  return !named || listed ? '' : (card.available_models[0]?.model_id ?? '');
}
