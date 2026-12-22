/**
 * The push of a refused reply to the iPhone that sent it. The message row holds its state, and the
 * notification pass sends it. A pass runs at least every minute, so the pass is also the retry.
 */
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import { notice_after_commit } from '../core/database/index.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { record_result } from './apns_data.ts';
import { NOTIFICATION_FRESHNESS_SECONDS } from './config.ts';
import type { APNsDevice, APNsResult, PendingAPNsDelivery } from './contracts.ts';
import { failed_reply_tag } from './logic/failed_reply.ts';
import { subject_destination } from './logic/policy.ts';
import { notification_label } from './logic/preview.ts';

const PUSH = "json_extract(m.payload,'$.notification_reply.push')";
/** The app can register a new token, and Apple refuses the old one. */
const DEVICE = `d.device_id=(SELECT device_id FROM notification_apns_devices
  WHERE client_device_id=json_extract(m.payload,'$.notification_reply.device_id')
  ORDER BY updated_at DESC LIMIT 1)`;
const oldest_settled_at = (now: number) => (now - NOTIFICATION_FRESHNESS_SECONDS) * 1000;

/** Call it in the write that refuses the message. A message from elsewhere has no reply mark. */
export function push_refused_reply(tx: TransactionSql, message_order: number): void {
  const marked = tx.run(
    `UPDATE messages SET payload=json_set(payload,'$.notification_reply.push','pending')
      WHERE message_order=? AND conversation_id IS NOT NULL AND json_extract(payload,'$.notification_reply') IS NOT NULL`,
    [message_order],
  );
  if (marked.changes) notice_after_commit(tx, ATTENTION_CHANGED);
}
/** A resend names the refused row that it sends again. */
export function stop_push_of_resent_reply(
  tx: TransactionSql,
  refused: { conversation_id: string; sequence: number },
): void {
  tx.run(
    `UPDATE messages AS m SET payload=json_set(m.payload,'$.notification_reply.push','stopped')
      WHERE m.conversation_id=? AND ${PUSH}='pending' AND m.message_id=(
        SELECT json_extract(e.payload,'$.sender_message_id') FROM conversation_events e
        WHERE e.conversation_id=m.conversation_id AND e.sequence=?)`,
    [refused.conversation_id, refused.sequence],
  );
}
/** The app shows its own alert only when this is false. */
export function refusal_has_push(sql: ReadSql, message_order: number, now: number): boolean {
  return (
    sql.get(
      `SELECT 1 FROM messages m WHERE m.message_order=? AND (${PUSH}='delivered' OR (${PUSH}='pending'
        AND m.settled_at>? AND EXISTS (SELECT 1 FROM notification_apns_devices d WHERE ${DEVICE})))`,
      [message_order, oldest_settled_at(now)],
    ) !== undefined
  );
}
/** The first push after this message that is still due. */
export function next_refused_reply_push(
  sql: ReadSql,
  after: number,
  now: number,
): { message_order: number; delivery: PendingAPNsDelivery } | null {
  const row = sql.get<
    APNsDevice & {
      message_order: number;
      message_id: string;
      conversation_id: string;
      recipient_kind: string;
      recipient_id: string;
      settled_at: number;
      name: string;
    }
  >(
    // The plus keeps the search on the settle time. The message order would read every message.
    `SELECT m.message_order,m.message_id,m.conversation_id,m.recipient_kind,m.recipient_id,m.settled_at,
        json_extract(m.payload,'$.notification_reply.name') AS name,
        d.device_id,d.device_token,d.bundle_id,d.environment,d.registration_version,d.updated_at
      FROM messages m JOIN notification_apns_devices d ON ${DEVICE}
      WHERE m.payload IS NOT NULL AND m.settled_at>? AND +m.message_order>? AND ${PUSH}='pending'
      ORDER BY +m.message_order LIMIT 1`,
    [oldest_settled_at(now), after],
  );
  if (row === undefined) return null;
  return {
    message_order: row.message_order,
    delivery: {
      edge: {
        subject_kind: row.recipient_kind,
        subject_id: row.recipient_id,
        notification_type: 'reply_refused',
        generation: row.message_order,
      },
      device: row,
      intent: {
        title: 'Reply not delivered',
        body: notification_label(row.name),
        route: subject_destination({ kind: row.recipient_kind, id: row.recipient_id }),
        tag: failed_reply_tag(row.message_id),
        reply: {
          conversation_id: row.conversation_id,
          message_id: row.message_id,
          recipient_kind: row.recipient_kind,
          recipient_id: row.recipient_id,
        },
      },
      attempts: 0,
      created_at: Math.floor(row.settled_at / 1000),
    },
  };
}
export function record_refused_reply_push(
  tx: TransactionSql,
  message_order: number,
  delivery: PendingAPNsDelivery,
  result: APNsResult,
  now: number,
): void {
  // This removes a dead token. No row of the delivery table has this edge.
  record_result(tx, delivery, result, now);
  if (!result.delivered && result.retryable) return;
  tx.run(
    `UPDATE messages AS m SET payload=json_set(m.payload,'$.notification_reply.push',?)
      WHERE m.message_order=? AND ${PUSH}='pending'`,
    [result.delivered ? 'delivered' : 'failed', message_order],
  );
}
