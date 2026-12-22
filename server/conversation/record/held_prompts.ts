/** Durable custody for the conversation's held line. */
import type { Database as FullDatabase, TransactionSql } from '../../core/database/contracts.ts';
import {
  hold_task_notice_delivery,
  hold_recipient_delivery,
} from '../../message_delivery/data/recipient_deliveries.ts';
import type { Message } from '../runtime/contracts.ts';
import { message_content_json_entries, message_content_from_stored } from '../message_content.ts';
import { uncertain_row } from '../runtime/messages.ts';
import { with_stored_selection_change } from './data/run_choice.ts';
import {
  conversation_event_payload_from_canonical_json,
  conversation_event_payload_to_canonical_json,
} from './codec.ts';

function held_payload(message: Message): string {
  const {
    recording_receipt: _receipt,
    content: _content,
    recovery_references: _references,
    ...values
  } = message;
  return JSON.stringify({
    ...values,
    ...message_content_json_entries(message.content),
    canonical: conversation_event_payload_to_canonical_json(
      uncertain_row(message, message.requested_mode ?? 'queue', 'delivery uncertain'),
    ),
  });
}

/** Runs before every waiting message, because its model change must reach them too. */
export function save_model_notice(
  tx: TransactionSql,
  conversation_id: string,
  notice: Message,
): boolean {
  if (!hold_task_notice_delivery(tx, conversation_id, notice, false)) return false;
  tx.run('UPDATE conversation_held_prompts SET position=position+1 WHERE conversation_id=?', [
    conversation_id,
  ]);
  tx.run(
    'INSERT INTO conversation_held_prompts(held_prompt_id,conversation_id,position,payload) VALUES(?,?,0,?)',
    [notice.held_prompt_id, conversation_id, held_payload(notice)],
  );
  return true;
}

/** The task ending, held line and recovery journal must commit together. */
export function save_task_notice(
  tx: TransactionSql,
  conversation_id: string,
  notice: Message,
  extend: boolean,
): boolean {
  if (!hold_task_notice_delivery(tx, conversation_id, notice, extend)) return false;
  if (extend) {
    tx.run(
      'UPDATE conversation_held_prompts SET payload=? WHERE held_prompt_id=? AND dispatching=0',
      [held_payload(notice), notice.held_prompt_id],
    );
  } else
    tx.run(
      'INSERT INTO conversation_held_prompts(held_prompt_id,conversation_id,position,payload) SELECT ?,?,COALESCE(MAX(position),-1)+1,? FROM conversation_held_prompts WHERE conversation_id=?',
      [notice.held_prompt_id, conversation_id, held_payload(notice), conversation_id],
    );
  return true;
}

export function save_held_prompt(
  database: Database,
  conversation_id: string,
  message: Message,
  position: number,
  runtime_held_ids: readonly string[],
): void {
  const payload = held_payload(message);
  database.write(
    (tx) => {
      if (!message.delivery_uncertain)
        hold_recipient_delivery(tx, conversation_id, message.sender_message_id);
      tx.run('DELETE FROM conversation_held_prompts WHERE held_prompt_id=? AND conversation_id=?', [
        message.held_prompt_id,
        conversation_id,
      ]);
      const rows = tx.all<{ held_prompt_id: string; dispatching: number }>(
        'SELECT held_prompt_id,dispatching FROM conversation_held_prompts WHERE conversation_id=? ORDER BY position',
        [conversation_id],
      );
      const at =
        position +
        rows.filter((row) => row.dispatching && !runtime_held_ids.includes(row.held_prompt_id))
          .length;
      rows.forEach((row, index) =>
        tx.run('UPDATE conversation_held_prompts SET position=? WHERE held_prompt_id=?', [
          index < at ? index : index + 1,
          row.held_prompt_id,
        ]),
      );
      tx.run(
        'INSERT INTO conversation_held_prompts(held_prompt_id,conversation_id,position,payload) VALUES(?,?,?,?)',
        [message.held_prompt_id, conversation_id, at, payload],
      );
    },
    { changeSignal: 'silent' },
  );
}

/**
 * The line that a home start continues. A message that perhaps arrived is not in it, because it is
 * never sent again. One that stopped before its command was placed keeps its position, and
 * recipient recovery releases it.
 */
export function read_held_prompts(database: Database, conversation_id: string): readonly Message[] {
  return database.read((sql) => {
    return sql
      .all<{ payload: string; dispatching: number }>(
        `SELECT h.payload,h.dispatching FROM conversation_held_prompts h WHERE h.conversation_id=?
        AND CASE h.dispatching WHEN 0 THEN NOT COALESCE(json_extract(h.payload,'$.delivery_uncertain'),0)
        ELSE EXISTS (
          SELECT 1 FROM recipient_deliveries r
          WHERE r.submission_id=h.conversation_id||':'||json_extract(h.payload,'$.sender_message_id')
          AND r.state='dispatching' AND r.native_transport='mailbox' AND NOT EXISTS (
            SELECT 1 FROM recipient_delivery_commands d JOIN executor_commands c USING(command_id)
            WHERE d.submission_id=r.submission_id AND d.attempt_id=r.attempt_id
            AND c.operation IN ('write_prompt','steer'))) END
        ORDER BY h.position`,
        [conversation_id],
      )
      .map((row) => {
        const stored = with_stored_selection_change(sql, conversation_id, JSON.parse(row.payload));
        const canonical = conversation_event_payload_from_canonical_json(
          'prompt_delivery_uncertain',
          stored.canonical,
        );
        return {
          ...stored,
          content: message_content_from_stored(stored),
          recovery_references:
            'recovery_references' in canonical ? canonical.recovery_references : [],
          recording_receipt: null,
          delivery_uncertain: Boolean(row.dispatching),
        } as Message;
      });
  });
}

export function settle_held_prompt(
  tx: TransactionSql,
  conversation_id: string,
  payload: { kind: string; sender_message_id?: string | null },
): void {
  if (
    !['prompt', 'prompt_delivery_refused', 'prompt_discarded'].includes(payload.kind) ||
    payload.sender_message_id == null
  )
    return;
  tx.run(
    "DELETE FROM conversation_held_prompts WHERE conversation_id=? AND json_extract(payload,'$.sender_message_id')=?",
    [conversation_id, payload.sender_message_id],
  );
}

type Database = Pick<FullDatabase, 'read' | 'write'>;
