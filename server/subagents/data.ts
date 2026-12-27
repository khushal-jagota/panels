import { subagent_of } from '../agent_identity/subagents.ts';
import type { Subagent } from '../agent_identity/subagents.ts';
import { message_content_text } from '../conversation/message_content.ts';
import { conversation_event_payload_from_canonical_json } from '../conversation/record/codec.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { recipient_keeps_notices } from '../message_delivery/data/lifecycles.ts';

/** The row of a sub-agent in the conversation of its asker is live while it works. */
export const works = (sql: ReadSql, { asking_conversation_id, subagent_id }: Subagent): boolean =>
  sql.get('SELECT 1 FROM conversation_background_tasks WHERE conversation_id=? AND task_id=?', [
    asking_conversation_id,
    subagent_id,
  ]) !== undefined;
/** Those that work, in the whole home or for one conversation. */
export function working(sql: ReadSql, asking_conversation_id: string | null = null): Subagent[] {
  return sql
    .all<{ conversation_id: string; task_id: string }>(
      `SELECT conversation_id,task_id FROM conversation_background_tasks
        WHERE task_id GLOB 'subagent_*' AND conversation_id=coalesce(?,conversation_id)`,
      [asking_conversation_id],
    )
    .flatMap(({ conversation_id, task_id }) => subagent_of(sql, conversation_id, task_id) ?? []);
}
export function last_run(
  sql: ReadSql,
  { asking_conversation_id, subagent_id }: Subagent,
): string | undefined {
  return sql.get<{ run_id: string }>(
    `SELECT json_extract(payload,'$.run_id') AS run_id FROM conversation_events
      WHERE conversation_id=? AND kind='background_task_started' AND json_extract(payload,'$.task_id')=?
      ORDER BY sequence DESC LIMIT 1`,
    [asking_conversation_id, subagent_id],
  )?.run_id;
}
/** Its own program can still work in the background after its turn. */
export const has_background_work = (sql: ReadSql, conversation_id: string): boolean =>
  sql.get('SELECT 1 FROM conversation_background_tasks WHERE conversation_id=?', [
    conversation_id,
  ]) !== undefined;

export function last_turn(
  sql: ReadSql,
  conversation_id: string,
): { turn_number: number; status: string } | undefined {
  return sql.get(
    "SELECT turn_number,status FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_latest_turn WHERE conversation_id=? AND kind='turn' ORDER BY turn_number DESC,identity DESC LIMIT 1",
    [conversation_id],
  );
}
/** The last thing that the sub-agent wrote after its last message. */
export function last_words(sql: ReadSql, conversation_id: string): string | null {
  const row = sql.get<{ payload: string }>(
    `SELECT payload FROM conversation_events WHERE conversation_id=? AND kind='agent_message'
      AND sequence>COALESCE((SELECT MAX(sequence) FROM conversation_events
        WHERE conversation_id=? AND kind='prompt'),0)
      ORDER BY sequence DESC LIMIT 1`,
    [conversation_id, conversation_id],
  );
  if (!row) return null;
  const said = conversation_event_payload_from_canonical_json('agent_message', row.payload);
  return said.kind === 'agent_message' ? message_content_text(said.content).trim() || null : null;
}
/** What the program itself counted in this conversation. Not each program counts. */
export function cost_words(sql: ReadSql, conversation_id: string): string | null {
  const used = sql.get<{ input: number | null; output: number | null }>(
    `SELECT json_extract(payload,'$.input_tokens') AS input,json_extract(payload,'$.output_tokens') AS output
      FROM conversation_events WHERE conversation_id=? AND kind='token_usage' ORDER BY sequence DESC LIMIT 1`,
    [conversation_id],
  );
  if (!used || (used.input === null && used.output === null)) return null;
  const count = (tokens: number | null) => (tokens ?? 0).toLocaleString('en-US');
  return `Its last count: ${count(used.input)} tokens in and ${count(used.output)} out.`;
}

/** `gone` is for good. An agent that `rests` can work again, and then it can ask again. */
export function state_of_asker(sql: ReadSql, asker: Principal | null): 'works' | 'rests' | 'gone' {
  if (asker === null) return 'gone';
  if (asker.kind === 'ticket') {
    const ticket = sql.get<{ stage: string; is_backlogged: number }>(
      'SELECT stage,is_backlogged FROM tickets WHERE id=?',
      [asker.id],
    );
    if (!ticket || ticket.stage === 'done') return 'gone';
    if (ticket.is_backlogged) return 'rests';
  }
  return recipient_keeps_notices(sql, asker) ? 'works' : 'rests';
}
/** Its conversation stays as a record. */
export function forget(tx: TransactionSql, conversation_id: string): void {
  tx.run('DELETE FROM agent_launch_tokens WHERE conversation_id=?', [conversation_id]);
  tx.run("DELETE FROM agents WHERE conversation_id=? AND agent_key GLOB 'subagent_*'", [
    conversation_id,
  ]);
}
