/** The saved card used by home setup. */
export interface AgentCard {
  readonly installed: boolean;
  readonly identity: { readonly status: string } | null;
  readonly available_models: readonly {
    readonly model_id: string;
    readonly resolved_model_id?: string | null;
  }[];
  readonly default_model_id?: string | null;
}

export function agent_is_ready(card: AgentCard): boolean {
  return (
    card.installed &&
    card.identity?.status !== 'unauthenticated' &&
    card.available_models.length > 0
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
