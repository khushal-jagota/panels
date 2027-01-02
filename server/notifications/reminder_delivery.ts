import { FIRST_PERSON } from '../core/authority/person.ts';
import type { NotificationLoopOptions } from './runtime.ts';
import { desktop_notification_streams } from './desktop_streams.ts';
import { due_pushes, reminder_status } from './reminders.ts';
import { read_web_push_identity } from './data.ts';
import { read_phones } from './apns_data.ts';
import type { PushSubscription } from './contracts.ts';
import { canonical_server_origin } from './payload.ts';

export async function deliver_reminders(
  { database, clock, adapter, apns_adapter, canonical_origin }: NotificationLoopOptions,
  stopped: () => boolean,
): Promise<number> {
  const streams = desktop_notification_streams(database);
  streams.sync_reminders();
  const now = clock.nowUnix();
  const pending = database.read((sql) => due_pushes(sql, now));
  const origin = canonical_server_origin(canonical_origin);
  let count = 0;
  for (const { intent, sent_at, created_at } of pending) {
    if (stopped()) break;
    const { tag } = intent;
    // Reserve before sending so a reconnect or a second pass cannot repeat the first dispatch.
    const claimed = database.write(
      (tx) =>
        tx.run(
          `UPDATE notification_reminders SET sent_at=? WHERE tag=? AND shown=0 AND
      sent_at IS ?`,
          [now, tag, sent_at],
        ).changes,
    );
    if (!claimed) continue;
    streams.send(intent);
    const current = () =>
      !stopped() && database.read((sql) => reminder_status(sql, tag)) !== undefined;
    const subscriptions = database.read((sql) =>
      sql.all<PushSubscription>(
        'SELECT subscription_id,endpoint,p256dh,auth FROM notification_push_subscriptions WHERE disabled_at IS NULL',
      ),
    );
    for (const subscription of subscriptions) {
      if (!current()) break;
      const identity = database.read(read_web_push_identity);
      count++;
      const result = await adapter.send(subscription, intent, identity, {
        subject: canonical_origin || 'https://localhost',
      });
      if (!stopped() && result.expired)
        database.write((tx) =>
          tx.run(
            'UPDATE notification_push_subscriptions SET disabled_at=? WHERE subscription_id=?',
            [now, subscription.subscription_id],
          ),
        );
    }
    // A phone has no display receipt. Only the first pass sends it the words.
    if (sent_at === null && origin && apns_adapter && current()) {
      for (const device of database.read(read_phones)) {
        if (!current() || !apns_adapter.reaches(device)) continue;
        count++;
        await apns_adapter.send(
          {
            device,
            intent,
            attempts: 0,
            created_at,
            edge: {
              subject_kind: 'person',
              subject_id: FIRST_PERSON.id,
              notification_type: 'reminder',
              generation: 1,
            },
          },
          { server_url: origin, now },
        );
      }
    }
  }
  return count;
}
