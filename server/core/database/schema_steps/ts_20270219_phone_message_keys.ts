import type { SchemaStepBody } from './contracts.ts';

/** A phone with a message key gets its notifications through the service. Every phone from before
 * this step has none, so it keeps the direct way. */
export const phone_message_keys_step: SchemaStepBody = {
  revision: 'ts_20270219_phone_message_keys',
  apply(tx) {
    tx.run('ALTER TABLE notification_apns_devices ADD COLUMN message_key TEXT');
    tx.run('ALTER TABLE notification_live_activities ADD COLUMN next_attempt_at INTEGER');
  },
};
