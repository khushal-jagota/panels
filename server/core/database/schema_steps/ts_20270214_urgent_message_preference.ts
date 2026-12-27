/** The User can switch "Urgent messages". Keep every saved preference. */
import type { SchemaStepBody } from './contracts.ts';

export const urgent_message_preference_step: SchemaStepBody = {
  revision: 'ts_20270214_urgent_message_preference',
  apply(tx) {
    tx.run(
      "CREATE TABLE notification_preferences_next (subject_key TEXT NOT NULL CHECK (subject_key IN ('tickets','chief','managers','goals','panels','urgent')),notification_type TEXT NOT NULL CHECK (notification_type IN ('awaiting_reply','awaiting_answer','awaiting_approval','assigned','errored','stall_alarm','backup_failed','urgent_message')),enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),updated_at INTEGER NOT NULL, PRIMARY KEY(subject_key, notification_type))",
    );
    tx.run(
      'INSERT INTO notification_preferences_next (subject_key,notification_type,enabled,updated_at) SELECT subject_key,notification_type,enabled,updated_at FROM notification_preferences',
    );
    tx.run('DROP TABLE notification_preferences');
    tx.run('ALTER TABLE notification_preferences_next RENAME TO notification_preferences');
  },
};
