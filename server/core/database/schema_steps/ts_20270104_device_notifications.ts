import type { SchemaStepBody } from './contracts.ts';

/** Remove deletes a device's notification tokens, so each token names the app that registered it.
 * An existing token has no known app. It gets one when that app next registers. */
export const device_notifications_step: SchemaStepBody = {
  revision: 'ts_20270104_device_notifications',
  apply(tx) {
    tx.run('ALTER TABLE notification_apns_devices ADD COLUMN client_device_id TEXT');
    tx.run('ALTER TABLE notification_push_subscriptions ADD COLUMN client_device_id TEXT');
  },
};
