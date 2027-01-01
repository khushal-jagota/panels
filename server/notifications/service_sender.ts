/** Sends through our notification service, for a home without an Apple key. push_service/ answers. */
import { notification_payload } from './payload.ts';
import type {
  APNsAdapter,
  APNsResult,
  LiveActivityPush,
  NotificationIntent,
  PendingAPNsDelivery,
} from './contracts.ts';
import {
  APNS_DELIVERY_TTL_SECONDS,
  APNS_TIMEOUT_SECONDS,
  PUSH_SERVICE_MAX_WAIT_SECONDS,
} from './config.ts';
import { canonical_server_origin } from './payload.ts';
import { is_failed_reply_tag } from './logic/failed_reply.ts';
import { LOCKED_ALERT_MAX_BYTES, lock_alert, locked_replace_id } from './logic/locked_alert.ts';
import { bounded_text } from './logic/preview.ts';

/** An alarm can hold text of any length. */
function fitting_payload(
  intent: NotificationIntent,
  origin: string,
  scheme: PendingAPNsDelivery['device']['address_scheme'],
): Buffer {
  const whole = notification_payload(intent, origin, scheme);
  if (whole.length <= LOCKED_ALERT_MAX_BYTES) return whole;
  const cut = (characters: number) =>
    notification_payload(
      { ...intent, body: bounded_text(intent.body, characters) },
      origin,
      scheme,
    );
  let fits = 1;
  let too_long = LOCKED_ALERT_MAX_BYTES;
  while (too_long - fits > 1) {
    const middle = Math.floor((fits + too_long) / 2);
    if (cut(middle).length <= LOCKED_ALERT_MAX_BYTES) fits = middle;
    else too_long = middle;
  }
  return cut(fits);
}

export class ServiceSender implements APNsAdapter {
  private readonly url: string;
  constructor(url: string) {
    this.url = url.replace(/\/+$/, '') + '/v1/send';
  }
  close(): void {}
  reaches(phone: { message_key: string | null }): boolean {
    return phone.message_key !== null;
  }
  async send(
    delivery: PendingAPNsDelivery,
    options: { server_url: string; now: number },
  ): Promise<APNsResult> {
    const { device, intent } = delivery;
    const origin = canonical_server_origin(options.server_url);
    if (!origin || device.message_key === null)
      return { delivered: false, error: 'Native delivery configuration does not match' };
    const payload = fitting_payload(intent, origin, delivery.device.address_scheme);
    if (payload.length > LOCKED_ALERT_MAX_BYTES)
      return { delivered: false, error: 'Native notification payload exceeds the size limit' };
    return this.request(device.device_token, {
      kind: 'alert',
      sealed: lock_alert(device.message_key, payload),
      // The phone replaces its own alert of a refused reply by this open tag.
      replace_id: is_failed_reply_tag(intent.tag)
        ? intent.tag
        : locked_replace_id(device.message_key, intent.tag),
      expires_at: delivery.created_at + APNS_DELIVERY_TTL_SECONDS,
      urgent: intent.urgent === true,
    });
  }
  /** Apple gives no way to lock a card, so the title of the newest item stays at home. */
  send_live_activity(push: LiveActivityPush, options: { now: number }): Promise<APNsResult> {
    const { kind, content, generation } = push.plan;
    return this.request(push.token, {
      kind,
      count: content.count,
      skipped: content.skipped,
      generation,
      at: options.now,
    });
  }
  private async request(address: string, body: object): Promise<APNsResult> {
    let status: number;
    let answer: { code?: unknown; retry_after?: unknown; invalidated_at_ms?: unknown };
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${address}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(APNS_TIMEOUT_SECONDS * 1000),
      });
      status = response.status;
      // A page of a proxy is no answer of the service, so it must never remove a phone.
      answer = Object(await response.json().catch(() => null));
    } catch (error) {
      const timeout = error instanceof Error && error.name === 'TimeoutError';
      console.warn(`Notification service did not answer (${timeout ? 'timeout' : 'transport'})`);
      return {
        delivered: false,
        retryable: true,
        error: 'Notification service did not answer',
        failure_category: timeout ? 'timeout' : 'transport',
      };
    }
    if (answer.code === 'sent') return { delivered: true, status };
    const failed: APNsResult = {
      delivered: false,
      status,
      failure_category: 'rejected',
      error: `Notification service refused delivery (HTTP ${status})`,
    };
    const { retry_after, invalidated_at_ms } = answer;
    if (typeof retry_after === 'number' && retry_after > 0)
      failed.retry_after = Math.min(Math.ceil(retry_after), PUSH_SERVICE_MAX_WAIT_SECONDS);
    if (answer.code === 'gone')
      return {
        ...failed,
        dead_token: true,
        invalidated_at_ms: Number.isInteger(invalidated_at_ms) ? Number(invalidated_at_ms) : null,
      };
    if (answer.code === 'limit') return failed;
    if (answer.code === 'bad_request') {
      console.error('Notification service refused the form of a request');
      return { ...failed, malformed: true };
    }
    console.warn(`Notification service cannot send now (HTTP ${status})`);
    return { ...failed, retryable: true };
  }
}
