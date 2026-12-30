import { NOTIFICATION_DESTINATIONS } from '../../notifications/logic/destinations.ts';
import type { ReadAccess } from '../../core/database/contracts.ts';
import type { NotificationIntent } from '../../notifications/contracts.ts';
import type { PhoneWayConfig } from '../../notifications/phone_sender.ts';
import { read_push_targets, send_push } from '../../stalls/alarms.ts';
import type { UpdateAttempt } from './contracts.ts';

export function update_failure_intent(attempt: UpdateAttempt): NotificationIntent {
  return {
    title: 'Regular Staff: update failed',
    body: attempt.detail ?? 'The update failed. Regular Staff recorded no reason.',
    route: NOTIFICATION_DESTINATIONS.exact.home,
    tag: 'panels-update-failed',
    reply: null,
  };
}

export async function notify_update_failure(
  database: Pick<ReadAccess, 'read'>,
  config: PhoneWayConfig,
  attempt: UpdateAttempt,
): Promise<void> {
  const targets = database.read(read_push_targets);
  const { StandardsWebPushAdapter } = await import('../../notifications/web_push.ts');
  const { open_phone_sender } = await import('../../notifications/phone_sender.ts');
  const { canonical_server_origin } = await import('../../notifications/payload.ts');
  const origin = canonical_server_origin(config.trusted_ingress_canonical_origin);
  const apns = open_phone_sender(config);
  try {
    await send_push(update_failure_intent(attempt), targets, {
      web_push: new StandardsWebPushAdapter(),
      apns,
      origin,
      now_s: Math.floor(Date.now() / 1000),
      source: {
        label: 'update failure',
        subject_id: 'update',
        notification_type: 'update_failed',
      },
    });
  } finally {
    await apns?.close();
  }
}
