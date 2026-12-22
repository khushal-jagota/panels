/** Messages of a person that a removed machine never got. They wait here for the new conversation. */
import { randomUUID } from 'node:crypto';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { OWNER, PlannerError } from '../core/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { PromptDeliveryRefused } from '../conversation/contracts.ts';
import {
  MessageText,
  message_content_from_stored,
  message_content_text,
  text_message_content,
} from '../conversation/message_content.ts';

const new_id = () => `moved:${randomUUID()}`;

/**
 * Call it in the write that moves the work. A message counts as fetched when the machine took its
 * prompt or its steer. The start of the agent carries no message.
 */
export function save_messages_never_fetched(
  tx: TransactionSql,
  conversation_id: string,
  owner_key: string,
): void {
  for (const { payload } of tx.all<{ payload: string }>(
    "SELECT r.payload FROM recipient_deliveries r WHERE r.conversation_id=? AND r.state IN ('awaiting_lifecycle','pending','held','dispatching') " +
      "AND json_extract(r.payload,'$.sender.kind')='owner' AND NOT COALESCE(json_extract(r.payload,'$.system_generated'),0) " +
      'AND NOT EXISTS (SELECT 1 FROM recipient_delivery_commands c JOIN executor_commands e USING(command_id) ' +
      "WHERE c.submission_id=r.submission_id AND e.operation IN ('write_prompt','steer') AND e.state<>'waiting') ORDER BY r.delivery_order",
    [conversation_id],
  )) {
    const stored = JSON.parse(payload);
    const content = message_content_from_stored(stored);
    const text =
      message_content_text(content) +
      (content.some((piece) => !(piece instanceof MessageText))
        ? ' (It also carried attachments, which are not repeated here.)'
        : '');
    tx.run('INSERT INTO moved_messages(owner_key,message_id,sender_label,text) VALUES(?,?,?,?)', [
      owner_key,
      new_id(),
      stored.sender_label,
      text,
    ]);
  }
}
export function owners_with_moved_messages(sql: ReadSql): string[] {
  return sql
    .all<{ owner_key: string }>(
      'SELECT owner_key FROM moved_messages GROUP BY owner_key ORDER BY MIN(position)',
    )
    .map((row) => row.owner_key);
}
/** Its delivery is recorded and was not refused. */
function took_message(sql: ReadSql, conversation_id: string, message_id: string): boolean {
  const state =
    sql.get<{ state: string }>('SELECT state FROM recipient_deliveries WHERE submission_id=?', [
      `${conversation_id}:${message_id}`,
    ])?.state ??
    // The ledger drops a settled row. The conversation keeps the event.
    sql.get<{ state: string }>(
      "SELECT kind AS state FROM conversation_events WHERE json_extract(payload,'$.sender_message_id')=? AND conversation_id=? AND kind IN ('prompt','prompt_delivery_refused','prompt_delivery_uncertain','prompt_discarded') ORDER BY sequence DESC LIMIT 1",
      [message_id, conversation_id],
    )?.state;
  return state !== undefined && !['refused', 'prompt_delivery_refused'].includes(state);
}
/** In order, each one time, also when an earlier try stopped between a send and its record. */
export async function send_moved_messages(
  database: Database,
  system: ConversationSystem,
  owner_key: string,
  conversation_id: string,
): Promise<void> {
  const rows = database.read((sql) =>
    sql.all<{
      position: number;
      message_id: string;
      sender_label: string;
      text: string;
      sent_to: string | null;
    }>('SELECT * FROM moved_messages WHERE owner_key=? ORDER BY position', [owner_key]),
  );
  const forget = (position: number) =>
    database.write((tx) => tx.run('DELETE FROM moved_messages WHERE position=?', [position]));
  for (const { position, sent_to, sender_label, text, ...row } of rows) {
    let { message_id } = row;
    if (sent_to !== null) {
      const sent = sent_to;
      const accepted = database.read((sql) => took_message(sql, sent, message_id));
      if (accepted) {
        forget(position);
        continue;
      }
      message_id = new_id();
    }
    database.write((tx) =>
      tx.run('UPDATE moved_messages SET message_id=?,sent_to=? WHERE position=?', [
        message_id,
        conversation_id,
        position,
      ]),
    );
    const fate = await system.send(conversation_id, text_message_content(text), {
      sender_label,
      sender: OWNER,
      sender_message_id: message_id,
      mode: 'queue',
    });
    if (fate instanceof PromptDeliveryRefused)
      throw new PlannerError(
        'validation',
        'The work moved, but the new conversation refused a message that waited. The message is kept. Restart Regular Staff to send it again.',
      );
    forget(position);
  }
}
