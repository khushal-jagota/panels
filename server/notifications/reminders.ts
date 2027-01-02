import { FIRST_PERSON } from '../core/authority/person.ts';
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import { notice_after_commit } from '../core/database/index.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { NotificationIntent } from './contracts.ts';
import { NOTIFICATION_FRESHNESS_SECONDS } from './config.ts';
import { randomUUID } from 'node:crypto';

export interface ReminderNotification {
  title: string;
  body: string;
  route: string;
  button?: NotificationIntent['button'];
  wait_until_shown?: boolean;
}

export function enqueue_reminder(
  tx: TransactionSql,
  recipient_id: string,
  name: string,
  notification: ReminderNotification,
  now: number,
): void {
  withdraw_reminder(tx, name);
  notice_after_commit(tx, ATTENTION_CHANGED);
  tx.run(
    `INSERT INTO notification_reminders(tag,recipient_id,name,content,created_at)
     VALUES(?,?,?,?,?)`,
    [`reminder:${randomUUID()}`, recipient_id, name, JSON.stringify(notification), now],
  );
}

export function withdraw_reminder(tx: TransactionSql, name: string): void {
  if (tx.run('DELETE FROM notification_reminders WHERE name=?', [name]).changes)
    notice_after_commit(tx, ATTENTION_CHANGED);
}

interface ReminderRow {
  tag: string;
  content: string;
  created_at: number;
  sent_at: number | null;
}

function intent(row: ReminderRow): NotificationIntent {
  const { title, body, route, button }: ReminderNotification = JSON.parse(row.content);
  return {
    title,
    body,
    route: route.startsWith('#/') ? '/' + route : route,
    button,
    tag: row.tag,
    reply: null,
  };
}

const waiting = "shown=0 AND json_extract(content,'$.wait_until_shown')=1";

export function reminder_tags(sql: ReadSql): string[] {
  return sql
    .all<{ tag: string }>('SELECT tag FROM notification_reminders WHERE recipient_id=?', [
      FIRST_PERSON.id,
    ])
    .map((row) => row.tag);
}

export function missed_reminders(sql: ReadSql): NotificationIntent[] {
  return sql
    .all<ReminderRow>(
      `SELECT * FROM notification_reminders WHERE recipient_id=? AND sent_at IS NOT NULL AND ${waiting}`,
      [FIRST_PERSON.id],
    )
    .map(intent);
}

export function desktop_reminders(sql: ReadSql, replay: boolean) {
  return { tags: reminder_tags(sql), missed: replay ? missed_reminders(sql) : [] };
}

export function reminder_status(sql: ReadSql, tag: string) {
  return sql.get<{ shown: number }>(
    'SELECT shown FROM notification_reminders WHERE recipient_id=? AND tag=?',
    [FIRST_PERSON.id, tag],
  );
}

export function reminder_shown(tx: TransactionSql, tag: string): boolean {
  // Keep only the identity for withdrawal after the first receipt.
  return (
    tx.run(
      "UPDATE notification_reminders SET shown=1,content='{}' WHERE recipient_id=? AND tag=?",
      [FIRST_PERSON.id, tag],
    ).changes > 0
  );
}

export function due_pushes(sql: ReadSql, now: number) {
  return sql
    .all<ReminderRow>(
      `SELECT * FROM notification_reminders WHERE recipient_id=? AND
    ((sent_at IS NULL AND (created_at>? OR ${waiting})) OR (sent_at<=? AND ${waiting}))`,
      [FIRST_PERSON.id, now - NOTIFICATION_FRESHNESS_SECONDS, now - NOTIFICATION_FRESHNESS_SECONDS],
    )
    .map((row) => ({ intent: intent(row), sent_at: row.sent_at, created_at: row.created_at }));
}
