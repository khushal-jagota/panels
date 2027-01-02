import { randomUUID } from 'node:crypto';
import { stringify_python_json } from '../core/http/numeric_json.ts';
import { DELIVERY_IS_URGENT, TASK_ALERT_IS_CURRENT } from './attention.ts';
import { expire_stale_deliveries } from './data.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  APNsDevice,
  APNsResult,
  EdgeKey,
  NotificationIntent,
  NotificationReply,
  PendingAPNsDelivery,
} from './contracts.ts';
import {
  APNS_BATCH_SIZE,
  APNS_DELIVERY_TTL_SECONDS,
  APNS_MAX_ATTEMPTS,
  APNS_RETRY_BASE_SECONDS,
} from './config.ts';
/** Every reader of phones uses these columns, so none sends an address to Apple as a token. */
const PHONE_FACTS =
  'phone.device_id,phone.device_token,phone.bundle_id,phone.environment,phone.registration_version,phone.updated_at';
export const PHONE_COLUMNS = `${PHONE_FACTS},phone.message_key,
  (SELECT json_extract(client.identity_json,'$.address_scheme') FROM client_versions client
   WHERE client.kind='ios' AND client.device_id=phone.client_device_id) AS address_scheme`;
export function read_phones(sql: ReadSql): APNsDevice[] {
  // During an update, an alarm of the new release can read the database before its step ran.
  const has_key = sql.get(
    "SELECT 1 FROM pragma_table_info('notification_apns_devices') WHERE name='message_key'",
  );
  const columns = has_key
    ? PHONE_COLUMNS
    : `${PHONE_FACTS},NULL AS message_key,NULL AS address_scheme`;
  return sql.all<APNsDevice>(
    `SELECT ${columns} FROM notification_apns_devices phone ORDER BY phone.created_at,phone.device_id`,
  );
}
export function register_device(
  sql: TransactionSql,
  options: {
    device_token: string;
    bundle_id: string;
    environment: APNsDevice['environment'];
    /** The iPhone app that registered, so Remove can delete its token. */
    client_device_id?: string | null;
    message_key?: string | null;
    now: number;
  },
): number {
  sql.run(
    `INSERT INTO notification_apns_devices
    (device_id,owner_id,device_token,bundle_id,environment,registration_version,created_at,updated_at,client_device_id,message_key)
    VALUES (?,?,?,?,?,1,?,?,?,?) ON CONFLICT(owner_id,device_token,bundle_id,environment)
    DO UPDATE SET updated_at=excluded.updated_at,registration_version=registration_version+1,
    message_key=excluded.message_key,
    client_device_id=COALESCE(excluded.client_device_id,client_device_id)`,
    [
      randomUUID().replaceAll('-', ''),
      'owner',
      options.device_token,
      options.bundle_id,
      options.environment,
      options.now,
      options.now,
      options.client_device_id ?? null,
      options.message_key ?? null,
    ],
  );
  return sql.get<{ registration_version: number }>(
    'SELECT registration_version FROM notification_apns_devices WHERE owner_id=? AND device_token=? AND bundle_id=? AND environment=?',
    ['owner', options.device_token, options.bundle_id, options.environment],
  )!.registration_version;
}
export function remove_device(
  sql: TransactionSql,
  options: { device_token: string; bundle_id: string; environment: APNsDevice['environment'] },
): boolean {
  return (
    sql.run(
      `DELETE FROM notification_apns_devices
    WHERE owner_id=? AND device_token=? AND bundle_id=? AND environment=?`,
      ['owner', options.device_token, options.bundle_id, options.environment],
    ).changes > 0
  );
}
export function queue_intent(
  sql: TransactionSql,
  edge: EdgeKey,
  intent: NotificationIntent,
  now: number,
): void {
  sql.run(
    `INSERT OR IGNORE INTO notification_apns_deliveries
    (subject_kind,subject_id,notification_type,generation,device_id,title,body,route,tag,reply_json,created_at,status,attempts,next_attempt_at)
    SELECT ?,?,?,?,device_id,?,?,?,?,?,?,'pending',0,? FROM notification_apns_devices WHERE owner_id=?`,
    [
      edge.subject_kind,
      edge.subject_id,
      edge.notification_type,
      edge.generation,
      intent.title,
      intent.body,
      intent.route,
      intent.tag,
      intent.reply === null
        ? null
        : stringify_python_json(
            {
              conversation_id: intent.reply.conversation_id,
              message_id: intent.reply.message_id,
              recipient_kind: intent.reply.recipient_kind,
              recipient_id: intent.reply.recipient_id,
            },
            { ensure_ascii: true },
          ),
      now,
      now,
      'owner',
    ],
  );
}
export function has_pending_deliveries(sql: ReadSql): boolean {
  return (
    sql.get(
      "SELECT 1 FROM notification_apns_deliveries WHERE status IN ('pending','retry') LIMIT 1",
    ) !== undefined
  );
}
export function pending_deliveries(sql: TransactionSql, now: number): PendingAPNsDelivery[] {
  expire_stale_deliveries(sql, now, true);
  return sql
    .all<
      EdgeKey &
        APNsDevice &
        NotificationIntent & { attempts: number; created_at: number; reply_json: string | null }
    >(
      `SELECT d.*,${DELIVERY_IS_URGENT} AS urgent,${PHONE_COLUMNS}
     FROM notification_apns_deliveries d JOIN notification_apns_devices phone USING(device_id)
     WHERE d.status IN ('pending','retry') AND d.next_attempt_at<=?
       AND ((d.subject_kind='ticket' AND EXISTS (SELECT 1 FROM tickets WHERE id=d.subject_id))
         OR (d.subject_kind='manager' AND EXISTS (SELECT 1 FROM managers WHERE id=d.subject_id)))
       AND ${TASK_ALERT_IS_CURRENT}
     ORDER BY d.next_attempt_at,d.device_id LIMIT ?`,
      [now, APNS_BATCH_SIZE],
    )
    .map((row) => ({
      edge: {
        subject_kind: row.subject_kind,
        subject_id: row.subject_id,
        notification_type: row.notification_type,
        generation: row.generation,
      },
      device: {
        device_id: row.device_id,
        device_token: row.device_token,
        bundle_id: row.bundle_id,
        environment: row.environment,
        registration_version: row.registration_version,
        updated_at: row.updated_at,
        message_key: row.message_key,
        address_scheme: row.address_scheme,
      },
      intent: {
        title: row.title,
        body: row.body,
        route: row.route,
        tag: row.tag,
        reply: row.reply_json === null ? null : (JSON.parse(row.reply_json) as NotificationReply),
        ...(row.urgent ? { urgent: true } : {}),
      },
      attempts: row.attempts,
      created_at: row.created_at,
    }));
}
export function record_result(
  sql: TransactionSql,
  delivery: PendingAPNsDelivery,
  result: APNsResult,
  now: number,
): void {
  const device = delivery.device;
  if (result.dead_token)
    sql.run(
      `DELETE FROM notification_apns_devices
    WHERE device_id=? AND registration_version=? AND (? IS NULL OR updated_at*1000<=?)`,
      [
        device.device_id,
        device.registration_version,
        result.invalidated_at_ms ?? null,
        result.invalidated_at_ms ?? null,
      ],
    );
  const attempts = delivery.attempts + 1;
  const next = now + APNS_RETRY_BASE_SECONDS * 2 ** (attempts - 1);
  const status = result.delivered
    ? 'delivered'
    : result.retryable &&
        attempts < APNS_MAX_ATTEMPTS &&
        next < delivery.created_at + APNS_DELIVERY_TTL_SECONDS
      ? 'retry'
      : 'failed';
  sql.run(
    `UPDATE notification_apns_deliveries SET status=?,attempts=?,next_attempt_at=?,delivered_at=?,last_error=?
    WHERE subject_kind=? AND subject_id=? AND notification_type=? AND generation=? AND device_id=?`,
    [
      status,
      attempts,
      next,
      result.delivered ? now : null,
      result.error ?? null,
      delivery.edge.subject_kind,
      delivery.edge.subject_id,
      delivery.edge.notification_type,
      delivery.edge.generation,
      device.device_id,
    ],
  );
}
