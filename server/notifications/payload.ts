/** What the iPhone app reads, whichever way it arrives. */
import { EARLIEST_APP_SCHEME, type AppScheme } from '../shared/appAddress.ts';
import type { LiveActivityPlan, NotificationIntent } from './contracts.ts';
import { LIVE_ACTIVITY_ATTRIBUTES_TYPE, MESSAGE_REPLY_CATEGORY } from './config.ts';
import { is_failed_reply_tag } from './logic/failed_reply.ts';

export function notification_payload(
  intent: NotificationIntent,
  origin: string,
  /** What the app on the phone names, or null for an earlier app. */
  scheme: AppScheme | null,
): Buffer {
  const failed_reply = is_failed_reply_tag(intent.tag);
  const reply = failed_reply ? null : intent.reply;
  return Buffer.from(
    JSON.stringify({
      aps: {
        alert: { title: intent.title, body: intent.body },
        sound: 'default',
        ...(intent.urgent ? { 'interruption-level': 'time-sensitive' } : {}),
        'thread-id': intent.tag,
        ...(reply === null
          ? {}
          : { category: MESSAGE_REPLY_CATEGORY[scheme ?? EARLIEST_APP_SCHEME] }),
      },
      server_url: origin,
      // iPhone build 21 understands only the older Manager route spelling.
      route: intent.route.replace(/^\/#\/workspace\/manager\//, '/#/workspace/item/'),
      ...(reply === null ? {} : { reply }),
      ...(failed_reply ? { failed_reply_conversation: intent.reply?.conversation_id } : {}),
    }),
  );
}
export function canonical_server_origin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Keep an explicit default port. URL.origin would drop it.
  const match = /^https:\/\/([^/?#]+)(\/?)(?:\?([^#]*))?(?:#(.*))?$/i.exec(raw);
  if (!match || match[1].includes('@') || match[3] || match[4]) return null;
  try {
    const parts = new URL(raw);
    if (!parts.hostname) return null;
    return `https://${match[1]}`;
  } catch {
    return null;
  }
}
/** Apple requires an alert for a Live Activity start; updates and ends carry none. */
export function live_activity_payload(plan: LiveActivityPlan, now: number): Buffer {
  const aps: Record<string, unknown> = {
    timestamp: now,
    event: plan.kind,
    'content-state': plan.content,
  };
  if (plan.kind === 'start') {
    aps['attributes-type'] = LIVE_ACTIVITY_ATTRIBUTES_TYPE;
    aps.attributes = { generation: plan.generation };
    aps.alert = { title: 'Review', body: 'Ready to review.' };
    aps['input-push-token'] = 1;
  }
  if (plan.kind === 'end') aps['dismissal-date'] = now - 1;
  return Buffer.from(JSON.stringify({ aps }));
}
