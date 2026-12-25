import type { RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { read_manager } from '../managers/data.ts';
import { read_ticket } from '../tickets/data/index.ts';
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
  const agent_conversation = (key: string): string | null =>
    sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [key],
    )?.conversation_id ?? null;
  let current: string | null;
  if (principal.kind === 'ticket') current = read_ticket(sql, principal.id).conversation_id;
  else if (principal.kind === 'chief') current = agent_conversation(CHIEF_AGENT_KEY);
  else if (principal.kind === 'manager')
    current = agent_conversation(read_manager(sql, principal.id).item.manager_agent_key);
  else current = null;
  if (current !== origin)
    throw new PlannerError('agent_forbidden', 'the requesting conversation is no longer current');
  return origin;
}
