/** A sub-agent never has more rights than the agent that asked for it, also after a change. */
import type { StartAccess } from '../agent_access/contracts.ts';
import { access_at_start, acts_without_a_yes, is_free } from '../agent_access/index.ts';
import { declared_access, modes_of } from '../agent_access/modes.ts';
import { subagent_in } from '../agent_identity/subagents.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';

const program_of = (sql: ReadSql, conversation_id: string): string | null =>
  sql.get<{ backend_key: string }>(
    'SELECT backend_key FROM conversations WHERE conversation_id=?',
    [conversation_id],
  )?.backend_key ?? null;

/**
 * Null: this program cannot be kept to the limits of the agent that asks. The modes of two programs
 * do not compare, so another program gets its first mode that asks, which is its strictest.
 */
export function access_of_subagent(
  sql: ReadSql,
  program: string,
  asking_conversation_id: string,
): StartAccess | null {
  const asking_program = program_of(sql, asking_conversation_id);
  if (program === asking_program || is_free(sql, asking_program))
    return access_at_start(sql, program);
  if (declared_access(program).cannot_ask)
    return read_dangerous_mode(sql).enabled ? { free: true } : null;
  const strictest = modes_of(program).find(({ acts }) => acts === 'asks');
  return strictest === undefined ? null : { free: false, mode: strictest.id };
}
/** For every conversation. Only a sub-agent has another access than the mode of its program. */
export function access_of_agent(
  sql: ReadSql,
  program: string,
  conversation_id: string,
): StartAccess {
  const subagent = subagent_in(sql, conversation_id);
  return subagent === null
    ? access_at_start(sql, program)
    : (access_of_subagent(sql, program, subagent.asking_conversation_id) ?? { free: false });
}
export function acts_without_a_yes_now(
  sql: ReadSql,
  program: string,
  conversation_id: string,
): boolean {
  const subagent = subagent_in(sql, conversation_id);
  return subagent === null
    ? acts_without_a_yes(sql, program)
    : read_dangerous_mode(sql).enabled ||
        access_of_subagent(sql, program, subagent.asking_conversation_id)?.free === true;
}
