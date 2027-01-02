import { supervisor_with_id } from '../managers/supervisors.ts';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { NOTIFICATION_FRESHNESS_SECONDS } from './config.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  AttentionEdge,
  NotificationMessage,
  EdgeKey,
  NotificationIntent,
  PendingDelivery,
  PushSubscription,
  WebPushIdentity,
  WebPushResult,
} from './contracts.ts';
import {
  NOTIFICATION_SUBJECTS,
  NOTIFICATION_TYPE_BY_ID,
  notification_preference_is_valid,
  URGENT_MESSAGE_TYPE,
  URGENT_SUBJECT_KEY,
} from './contracts.ts';
import {
  agent_attention_flags,
  DELIVERY_IS_URGENT,
  reconcile_attention as reconcile_source_attention,
  TASK_ALERT_IS_CURRENT,
  TICKET_ATTENTION_ROWS,
  ticket_attention_flags,
} from './attention.ts';
import type { TicketAttentionRow } from './attention.ts';
import { current_attention } from '../conversation/publication/attention.ts';
import { decide_notification } from './logic/policy.ts';
import { queue_intent } from './apns_data.ts';
export function preference_key(subject: string, type: string): string {
  return `${subject}/${type}`;
}
export function resolved_preferences(sql: ReadSql): Map<string, boolean> {
  const stored = new Map(
    sql
      .all<{ subject_key: string; notification_type: string; enabled: number }>(
        'SELECT subject_key,notification_type,enabled FROM notification_preferences',
      )
      .map((row) => [preference_key(row.subject_key, row.notification_type), !!row.enabled]),
  );
  const result = new Map<string, boolean>();
  for (const subject of NOTIFICATION_SUBJECTS)
    for (const type of subject.notification_type_ids) {
      const key = preference_key(subject.key, type);
      result.set(key, stored.get(key) ?? NOTIFICATION_TYPE_BY_ID.get(type)!.default_enabled);
    }
  return result;
}
export function set_preference(
  sql: TransactionSql,
  subject: string,
  type: string,
  enabled: boolean,
  now: number,
): void {
  if (!notification_preference_is_valid(subject, type))
    throw new Error(`unknown notification preference: ${subject}/${type}`);
  sql.run(
    `INSERT INTO notification_preferences(subject_key,notification_type,enabled,updated_at)
    VALUES (?,?,?,?) ON CONFLICT(subject_key,notification_type)
    DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at`,
    [subject, type, Number(enabled), now],
  );
}
export function seed_shipped_notification_preferences(sql: TransactionSql): void {
  if (sql.get('SELECT 1 FROM notification_preferences LIMIT 1')) return;
  sql.run(
    `INSERT INTO notification_preferences(subject_key,notification_type,enabled,updated_at)
    VALUES ('managers','errored',0,0)`,
  );
}
export function get_or_create_web_push_identity(sql: TransactionSql, now: number): WebPushIdentity {
  const existing = sql.get<WebPushIdentity>(
    'SELECT private_key,public_key FROM notification_web_push_identity WHERE singleton=1',
  );
  if (existing) return existing;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const public_key = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]).toString('base64url');
  sql.run(
    `INSERT OR IGNORE INTO notification_web_push_identity(singleton,private_key,public_key,created_at)
    VALUES (1,?,?,?)`,
    [privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'), public_key, now],
  );
  return read_web_push_identity(sql);
}
export function initialize_notifications(sql: TransactionSql, now: number): void {
  seed_shipped_notification_preferences(sql);
  get_or_create_web_push_identity(sql, now);
}
export function read_web_push_identity(sql: ReadSql): WebPushIdentity {
  const row = sql.get<WebPushIdentity>(
    'SELECT private_key,public_key FROM notification_web_push_identity WHERE singleton=1',
  );
  if (!row) throw new Error('Web Push identity was not initialized');
  return row;
}
export function register_subscription(
  sql: TransactionSql,
  options: {
    endpoint: string;
    p256dh: string;
    auth: string;
    /** The browser that subscribed, so Remove can delete its subscription. */
    client_device_id?: string | null;
    now: number;
  },
): PushSubscription {
  const { endpoint, p256dh, auth, client_device_id, now } = options;
  const id = createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
  sql.run(
    `INSERT INTO notification_push_subscriptions
    (subscription_id,endpoint,p256dh,auth,created_at,updated_at,disabled_at,client_device_id)
    VALUES (?,?,?,?,?,?,NULL,?) ON CONFLICT(endpoint) DO UPDATE SET
    p256dh=excluded.p256dh,auth=excluded.auth,updated_at=excluded.updated_at,disabled_at=NULL,
    client_device_id=COALESCE(excluded.client_device_id,client_device_id)`,
    [id, endpoint, p256dh, auth, now, now, client_device_id ?? null],
  );
  return sql.get<PushSubscription>(
    'SELECT subscription_id,endpoint,p256dh,auth FROM notification_push_subscriptions WHERE endpoint=?',
    [endpoint],
  )!;
}
export function remove_subscription(sql: TransactionSql, id: string): boolean {
  return (
    sql.run('DELETE FROM notification_push_subscriptions WHERE subscription_id=?', [id]).changes > 0
  );
}
export function active_subscription_ids(sql: ReadSql): string[] {
  return sql
    .all<{ subscription_id: string }>(
      `SELECT subscription_id FROM notification_push_subscriptions
    WHERE disabled_at IS NULL ORDER BY created_at,subscription_id`,
    )
    .map((row) => row.subscription_id);
}
/**
 * Deletes notification rows whose Ticket, Manager or agent is gone. Each delete of a subject
 * forgets its rows itself, so this runs only at start, for rows from before that rule.
 */
export function prune_missing_subjects(sql: TransactionSql): void {
  for (const table of [
    'notification_attention_edges',
    'notification_attention_state',
    'notification_deliveries',
  ])
    sql.run(
      `DELETE FROM ${table} WHERE
      (subject_kind='ticket' AND NOT EXISTS (SELECT 1 FROM tickets WHERE tickets.id=${table}.subject_id))
      OR (subject_kind='manager' AND NOT EXISTS (SELECT 1 FROM managers WHERE managers.id=${table}.subject_id))`,
    );
}
export function reconcile_attention(sql: TransactionSql): void {
  prune_missing_subjects(sql);
  // A flag that rises here belongs to the newest event, so an old event makes no late alert.
  const newest_event_at = new Map(
    sql
      .all<{ conversation_id: string; occurred_at: number }>(
        `SELECT c.conversation_id,COALESCE(e.created_at,c.created_at) AS occurred_at
         FROM conversations c LEFT JOIN conversation_events e
           ON e.conversation_id=c.conversation_id AND e.sequence=c.latest_sequence`,
      )
      .map((row) => [row.conversation_id, row.occurred_at]),
  );
  const conversations = current_attention(sql, newest_event_at.keys());
  const existing_state = new Map(
    sql
      .all<{
        subject_kind: string;
        subject_id: string;
        notification_type: string;
        active: number;
      }>(
        'SELECT subject_kind,subject_id,notification_type,active FROM notification_attention_state',
      )
      .map((row) => [`${row.subject_kind}:${row.subject_id}:${row.notification_type}`, row.active]),
  );
  const desired: Parameters<typeof reconcile_source_attention>[1][number][] = [];
  const needs_reconcile = (
    subject_kind: string,
    subject_id: string,
    notification_type: string,
    active: boolean,
    conversation: Parameters<typeof reconcile_source_attention>[1][number]['conversation'],
  ): boolean => {
    const key = `${subject_kind}:${subject_id}:${notification_type}`;
    const prior_active = existing_state.get(key);
    const urgent_message =
      active && notification_type === 'awaiting_reply'
        ? (conversation?.unread_urgent_message ?? null)
        : null;
    if (
      prior_active !== undefined &&
      !!prior_active === active &&
      !(active && notification_type === 'awaiting_answer') &&
      urgent_message === null
    )
      return false;
    existing_state.set(key, Number(active));
    return true;
  };
  for (const row of sql.all<TicketAttentionRow>(`${TICKET_ATTENTION_ROWS} ORDER BY tickets.id`)) {
    const conversation = conversations.get(row.conversation_id ?? '');
    const conversation_at = newest_event_at.get(row.conversation_id ?? '');
    const parked = row.pending_proposal
      ? (JSON.parse(row.pending_proposal) as { created_at: number })
      : null;
    const flags = ticket_attention_flags(row, conversation);
    for (const [notification_type, active] of Object.entries(flags)) {
      if (!needs_reconcile('ticket', row.id, notification_type, active, conversation)) continue;
      desired.push({
        subject_kind: 'ticket',
        subject_id: row.id,
        notification_type,
        conversation,
        conversation_id: row.conversation_id,
        active,
        occurred_at:
          ['awaiting_reply', 'awaiting_answer', 'errored'].includes(notification_type) &&
          conversation_at
            ? conversation_at
            : notification_type === 'awaiting_approval' && parked
              ? Math.max(parked.created_at, row.updated_at)
              : row.updated_at,
      });
    }
  }
  for (const row of sql.all<{
    agent_key: string;
    conversation_id: string | null;
    manager_id: string;
  }>(
    `SELECT a.agent_key,a.conversation_id,i.id manager_id FROM agents a
     JOIN managers i ON a.agent_key='manager_' || i.id ORDER BY a.agent_key`,
  )) {
    const conversation = conversations.get(row.conversation_id ?? '');
    for (const [notification_type, active] of agent_attention_flags(
      sql,
      row.agent_key,
      row.conversation_id,
      conversation,
    )) {
      if (!needs_reconcile('manager', row.manager_id, notification_type, active, conversation))
        continue;
      desired.push({
        subject_kind: 'manager',
        subject_id: row.manager_id,
        notification_type,
        conversation,
        conversation_id: row.conversation_id,
        active,
        occurred_at: newest_event_at.get(row.conversation_id ?? '') ?? 0,
      });
    }
  }
  if (desired.length > 0) reconcile_source_attention(sql, desired);
}
export function has_undecided_edges(sql: ReadSql): boolean {
  return (
    sql.get(
      "SELECT 1 FROM notification_attention_edges WHERE decided=0 AND subject_kind IN ('ticket','manager') LIMIT 1",
    ) !== undefined
  );
}
/** Decide each new edge once. Each notification the policy allows also lands in `allowed`. */
export function queue_deliveries(
  sql: TransactionSql,
  now: number,
  allowed: { edge: EdgeKey; intent: NotificationIntent }[] = [],
): number {
  const preferences = resolved_preferences(sql);
  const subscriptions = active_subscription_ids(sql);
  const rows = sql.all<
    EdgeKey & {
      occurred_at: number;
      context_json: string | null;
      task_alert_is_current: number;
    }
  >(
    `SELECT subject_kind,subject_id,notification_type,generation,occurred_at,context_json,${TASK_ALERT_IS_CURRENT} AS task_alert_is_current
     FROM notification_attention_edges d WHERE decided=0 AND subject_kind IN ('ticket','manager')
     ORDER BY occurred_at,subject_kind,subject_id,notification_type,generation`,
  );
  let decided = 0;
  for (const edge of rows) {
    const subject =
      edge.subject_kind === 'ticket'
        ? { kind: 'ticket' as const, id: edge.subject_id }
        : supervisor_with_id(edge.subject_id);
    const label = sql.get<{ title: string }>(
      `SELECT title FROM ${subject.kind === 'ticket' ? 'tickets' : 'managers'} WHERE id=?`,
      [subject.id],
    )?.title;
    if (label === undefined) continue;
    const key =
      subject.kind === 'ticket' ? 'tickets' : subject.kind === 'manager' ? 'managers' : 'chief';
    const context =
      edge.context_json === null
        ? {}
        : (JSON.parse(edge.context_json) as {
            subject_label?: string;
            permission?: boolean;
            action?: string;
            stage_label?: string;
            urgent_message?: string;
            message?: NotificationMessage;
          });
    const attention: AttentionEdge = {
      key: edge,
      subject,
      subject_label: context.subject_label ?? label,
      permission: context.permission,
      action: context.action,
      stage_label: context.stage_label ?? null,
      message: context.message ?? null,
      occurred_at: edge.occurred_at,
    };
    const urgent =
      context.urgent_message !== undefined &&
      preferences.get(preference_key(URGENT_SUBJECT_KEY, URGENT_MESSAGE_TYPE))!;
    const intent = decide_notification(attention, {
      urgent,
      enabled:
        !!edge.task_alert_is_current &&
        (urgent || (preferences.get(preference_key(key, edge.notification_type)) ?? false)),
    });
    if (intent) {
      allowed.push({ edge, intent });
      queue_intent(sql, edge, intent, now);
      for (const id of subscriptions)
        sql.run(
          `INSERT OR IGNORE INTO notification_deliveries
        (subject_kind,subject_id,notification_type,generation,subscription_id,title,body,route,tag,created_at,status,attempts,next_attempt_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,'pending',0,?)`,
          [
            edge.subject_kind,
            edge.subject_id,
            edge.notification_type,
            edge.generation,
            id,
            intent.title,
            intent.body,
            intent.route,
            intent.tag,
            now,
            now,
          ],
        );
    }
    sql.run(
      `UPDATE notification_attention_edges SET decided=1
      WHERE subject_kind=? AND subject_id=? AND notification_type=? AND generation=?`,
      [edge.subject_kind, edge.subject_id, edge.notification_type, edge.generation],
    );
    decided++;
  }
  return decided;
}
export const SUBJECT_STILL_EXISTS = `((d.subject_kind='ticket' AND EXISTS (SELECT 1 FROM tickets WHERE id=d.subject_id))
  OR (d.subject_kind='manager' AND EXISTS (SELECT 1 FROM managers WHERE id=d.subject_id)))`;
const CURRENT_ATTENTION = `EXISTS (SELECT 1 FROM notification_attention_state a
  JOIN notification_attention_edges e USING(subject_kind,subject_id,notification_type,generation)
  WHERE a.subject_kind=d.subject_kind AND a.subject_id=d.subject_id
    AND a.notification_type=d.notification_type AND a.generation=d.generation
    AND a.active=1 AND e.occurred_at>?)`;
export function expire_stale_deliveries(sql: TransactionSql, now: number, native = false): void {
  const table = native ? 'notification_apns_deliveries' : 'notification_deliveries';
  const cutoff = now - NOTIFICATION_FRESHNESS_SECONDS;
  sql.run(
    `UPDATE ${table} AS d SET status='expired'
     WHERE status IN ('pending','retry') AND (created_at<=? OR NOT ${CURRENT_ATTENTION})`,
    [cutoff, cutoff],
  );
}
export function delivery_is_current(sql: ReadSql, edge: EdgeKey, now: number): boolean {
  return !!sql.get(
    `SELECT 1 FROM notification_attention_state a
     JOIN notification_attention_edges e USING(subject_kind,subject_id,notification_type,generation)
     WHERE a.subject_kind=? AND a.subject_id=? AND a.notification_type=?
       AND a.generation=? AND a.active=1 AND e.occurred_at>?`,
    [
      edge.subject_kind,
      edge.subject_id,
      edge.notification_type,
      edge.generation,
      now - NOTIFICATION_FRESHNESS_SECONDS,
    ],
  );
}
export function has_pending_deliveries(sql: ReadSql): boolean {
  return (
    sql.get("SELECT 1 FROM notification_deliveries WHERE status IN ('pending','retry') LIMIT 1") !==
    undefined
  );
}
export function pending_deliveries(
  sql: TransactionSql,
  now: number,
  limit = 50,
): PendingDelivery[] {
  expire_stale_deliveries(sql, now);
  return sql
    .all<
      EdgeKey &
        PushSubscription & {
          title: string;
          body: string;
          route: string;
          tag: string;
          attempts: number;
          urgent: number;
        }
    >(
      `SELECT d.subject_kind,d.subject_id,d.notification_type,d.generation,d.attempts,d.title,d.body,d.route,d.tag,${DELIVERY_IS_URGENT} AS urgent,
       s.subscription_id,s.endpoint,s.p256dh,s.auth
     FROM notification_deliveries d JOIN notification_push_subscriptions s ON s.subscription_id=d.subscription_id
     WHERE d.status IN ('pending','retry') AND d.next_attempt_at<=? AND s.disabled_at IS NULL
       AND ${SUBJECT_STILL_EXISTS} AND ${TASK_ALERT_IS_CURRENT}
     ORDER BY d.next_attempt_at,d.subject_kind,d.subject_id,d.notification_type,d.generation LIMIT ?`,
      [now, limit],
    )
    .map((row) => ({
      edge: {
        subject_kind: row.subject_kind,
        subject_id: row.subject_id,
        notification_type: row.notification_type,
        generation: row.generation,
      },
      subscription: {
        subscription_id: row.subscription_id,
        endpoint: row.endpoint,
        p256dh: row.p256dh,
        auth: row.auth,
      },
      intent: {
        title: row.title,
        body: row.body,
        route: row.route,
        tag: row.tag,
        reply: null,
        ...(row.urgent ? { urgent: true } : {}),
      },
      attempts: row.attempts,
    }));
}
export function record_delivery_result(
  sql: TransactionSql,
  delivery: PendingDelivery,
  options: { now: number } & WebPushResult,
): void {
  const attempts = delivery.attempts + 1;
  const key = [
    delivery.edge.subject_kind,
    delivery.edge.subject_id,
    delivery.edge.notification_type,
    delivery.edge.generation,
    delivery.subscription.subscription_id,
  ];
  const where =
    ' WHERE subject_kind=? AND subject_id=? AND notification_type=? AND generation=? AND subscription_id=?';
  if (options.delivered) {
    sql.run(
      `UPDATE notification_deliveries SET status='delivered',attempts=?,last_error=NULL,delivered_at=?${where}`,
      [attempts, options.now, ...key],
    );
  } else if (options.expired) {
    sql.run('UPDATE notification_push_subscriptions SET disabled_at=? WHERE subscription_id=?', [
      options.now,
      delivery.subscription.subscription_id,
    ]);
    sql.run(`UPDATE notification_deliveries SET status='expired',attempts=?,last_error=?${where}`, [
      attempts,
      options.error ?? null,
      ...key,
    ]);
  } else {
    const next = options.now + Math.min(3600, 30 * 2 ** Math.min(attempts - 1, 7));
    sql.run(
      `UPDATE notification_deliveries SET status='retry',attempts=?,next_attempt_at=?,last_error=?${where}`,
      [attempts, next, options.error ?? null, ...key],
    );
  }
}
