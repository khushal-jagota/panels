import type { Principal, RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { read_manager } from '../managers/data.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { SUBAGENT_KEY_PREFIX, subagent_in } from '../agent_identity/subagents.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';

/** The caller's conversation, only while it is the current one of that agent. */
export function origin_conversation(sql: ReadSql, ctx: RequestContext): string {
  const principal = ctx.principal;
  const origin = ctx.conversationId;
  if (!origin)
    throw new PlannerError(
      'agent_forbidden',
      'a request card requires the employee conversation identity',
    );
  if (current_conversation(sql, principal) !== origin)
    throw new PlannerError('agent_forbidden', 'the requesting conversation is no longer current');
  return origin;
}
/** Null for a person, and for an agent that has no conversation now. */
export function current_conversation(sql: ReadSql, principal: Principal): string | null {
  const agent_conversation = (key: string): string | null =>
    sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [key],
    )?.conversation_id ?? null;
  if (principal.kind === 'ticket') return read_ticket(sql, principal.id).conversation_id;
  if (principal.kind === 'chief') return agent_conversation(CHIEF_AGENT_KEY);
  if (principal.kind === 'subagent') return agent_conversation(SUBAGENT_KEY_PREFIX + principal.id);
  if (principal.kind === 'manager')
    return agent_conversation(read_manager(sql, principal.id).item.manager_agent_key);
  return null;
}
/** The chat that shows a card of this conversation. A sub-agent has none, so its asker shows it. */
export const chat_of_cards = (sql: ReadSql, conversation_id: string): string =>
  subagent_in(sql, conversation_id)?.asking_conversation_id ?? conversation_id;
