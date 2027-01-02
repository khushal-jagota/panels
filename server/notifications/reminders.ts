import { randomUUID } from 'node:crypto';
import type { TransactionSql } from '../core/database/contracts.ts';

export interface ReminderNotification {
  title: string;
  body: string;
  route: string;
  button?: { label: string; url: string };
  wait_until_shown?: boolean;
}

export function enqueue_reminder(
  tx: TransactionSql,
  recipient_id: string,
  name: string,
  notification: ReminderNotification,
  now: number,
): void {
  withdraw_reminder(tx, recipient_id, name);
  tx.run(
    `INSERT INTO notification_reminders(tag,recipient_id,name,content,created_at)
     VALUES(?,?,?,?,?)`,
    [`reminder:${randomUUID()}`, recipient_id, name, JSON.stringify(notification), now],
  );
}

export function withdraw_reminder(tx: TransactionSql, recipient_id: string, name: string): void {
  tx.run('DELETE FROM notification_reminders WHERE recipient_id=? AND name=?', [recipient_id, name]);
}
