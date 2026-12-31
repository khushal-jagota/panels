/**
 * A sub-agent that Regular Staff starts has its conversation in the `agents` table, as an agent that
 * reviews does. Its key names the conversation of the agent that asked for it.
 */
import type { ReadSql } from '../core/database/contracts.ts';
import type { CardSubagent } from '../shared/conversationView.ts';
import type { Principal } from '../shared/identity.ts';

export const SUBAGENT_KEY_PREFIX = 'subagent_';
/** The sub-agent itself. It names the folder for its temporary files and its tmux. */
export const SUBAGENT_ID_ENV = 'PLAN_SUBAGENT_ID';
/** Not REGULAR_STAFF_MANAGER_ID, which would put the conversation in the history of the Manager. */
export const ASKING_MANAGER_ENV = 'PLAN_SUBAGENT_OF_MANAGER';

export interface Subagent {
  /** Also the ID of its task in the conversation of the agent that asked. */
  readonly subagent_id: string;
  readonly conversation_id: string;
  readonly asking_conversation_id: string;
}
interface Row {
  agent_key: string;
  conversation_id: string;
}
const SUBAGENT_ID = /^subagent_[0-9a-f]{8}$/;
export const is_subagent_id = (task_id: string): boolean => SUBAGENT_ID.test(task_id);
export const subagent_key = (asking_conversation_id: string, subagent_id: string): string =>
  `${SUBAGENT_KEY_PREFIX}${asking_conversation_id}/${subagent_id}`;
export const subagent_of_key = (agent_key: string): Principal => ({
  kind: 'subagent',
  id: agent_key.slice(SUBAGENT_KEY_PREFIX.length),
});
function from_row({ agent_key, conversation_id }: Row): Subagent {
  const [asking_conversation_id, subagent_id] = subagent_of_key(agent_key).id.split('/');
  return {
    subagent_id: subagent_id!,
    conversation_id,
    asking_conversation_id: asking_conversation_id!,
  };
}
/** Every sub-agent that can still work, or only those of one conversation. */
export function subagents(sql: ReadSql, asking_conversation_id?: string): Subagent[] {
  return sql
    .all<Row>(
      'SELECT agent_key,conversation_id FROM agents WHERE agent_key GLOB ? AND conversation_id IS NOT NULL ORDER BY rowid',
      [`${SUBAGENT_KEY_PREFIX}${asking_conversation_id ?? '*'}/*`],
    )
    .map(from_row);
}
export function subagent_of(
  sql: ReadSql,
  asking_conversation_id: string,
  subagent_id: string,
): Subagent | null {
  const row = sql.get<Row>(
    'SELECT agent_key,conversation_id FROM agents WHERE agent_key=? AND conversation_id IS NOT NULL',
    [subagent_key(asking_conversation_id, subagent_id)],
  );
  return row ? from_row(row) : null;
}
export function subagents_in(sql: ReadSql, conversation_ids: readonly string[]): Subagent[] {
  return sql
    .all<Row>(
      `SELECT agent_key,conversation_id FROM agents
        WHERE conversation_id IN (SELECT value FROM json_each(?)) AND agent_key GLOB '${SUBAGENT_KEY_PREFIX}*'`,
      [JSON.stringify(conversation_ids)],
    )
    .map(from_row);
}
/** The conversations that ever asked and whose sub-agents still have their identity. */
export const asking_conversations = (sql: ReadSql): string[] =>
  sql
    .all<{ asking: string }>(
      `SELECT DISTINCT substr(agent_key,?,instr(agent_key,'/')-?) AS asking FROM agents WHERE agent_key GLOB '${SUBAGENT_KEY_PREFIX}*'`,
      [SUBAGENT_KEY_PREFIX.length + 1, SUBAGENT_KEY_PREFIX.length + 1],
    )
    .map(({ asking }) => asking);
/** The sub-agent that has this conversation, or null for every other conversation. */
export function subagent_in(sql: ReadSql, conversation_id: string): Subagent | null {
  const row = sql.get<Row>(
    `SELECT agent_key,conversation_id FROM agents WHERE conversation_id=? AND agent_key GLOB '${SUBAGENT_KEY_PREFIX}*'`,
    [conversation_id],
  );
  return row ? from_row(row) : null;
}
/** The words of its row: the model and the title. The row stays in the conversation of the asker. */
export function subagent_name(
  sql: ReadSql,
  { subagent_id, asking_conversation_id }: Pick<Subagent, 'subagent_id' | 'asking_conversation_id'>,
): string {
  return (
    sql.get<{ name: string }>(
      `SELECT json_extract(payload,'$.task_description') AS name FROM conversation_events
        WHERE conversation_id=? AND kind='background_task_started' AND json_extract(payload,'$.task_id')=?
        ORDER BY sequence DESC LIMIT 1`,
      [asking_conversation_id, subagent_id],
    )?.name ?? 'without a name'
  );
}
export function asking_subagent(
  sql: ReadSql,
  { principal, conversationId }: { principal: Principal; conversationId: string | null },
): CardSubagent | null {
  if (principal.kind !== 'subagent' || conversationId === null) return null;
  const subagent = subagent_in(sql, conversationId);
  return subagent && { subagent_id: subagent.subagent_id, name: subagent_name(sql, subagent) };
}
