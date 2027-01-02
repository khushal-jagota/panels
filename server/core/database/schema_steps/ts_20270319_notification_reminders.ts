import type { SchemaStepBody } from './contracts.ts';

export const notification_reminders_step: SchemaStepBody = {
  revision: 'ts_20270319_notification_reminders',
  apply(tx) {
    tx.run(`CREATE TABLE notification_reminders (
      tag TEXT PRIMARY KEY,
      recipient_id TEXT NOT NULL,
      name TEXT NOT NULL UNIQUE,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      sent_at INTEGER,
      shown INTEGER NOT NULL DEFAULT 0
    )`);
  },
};
