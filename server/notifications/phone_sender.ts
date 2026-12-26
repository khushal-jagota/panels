/** The one place that chooses how a home reaches each iPhone. */
import type { Config } from '../core/config.ts';
import { TokenAPNsAdapter } from './apns.ts';
import type { APNsAdapter } from './contracts.ts';
import { canonical_server_origin } from './payload.ts';
import { ServiceSender } from './service_sender.ts';

export type PhoneWayConfig = Pick<
  Config,
  'apns' | 'push_service_url' | 'trusted_ingress_canonical_origin'
>;
/** What the app must register: its Apple token, an address of the service, or nothing. */
export function iphone_push_way(config: PhoneWayConfig): 'direct' | 'service' | 'off' {
  if (!canonical_server_origin(config.trusted_ingress_canonical_origin)) return 'off';
  if (config.apns) return 'direct';
  return config.push_service_url ? 'service' : 'off';
}
/** A phone with a message key goes through the service, and each other phone directly to Apple. */
export function open_phone_sender(config: PhoneWayConfig): APNsAdapter | null {
  const senders: APNsAdapter[] = [];
  if (config.apns) senders.push(new TokenAPNsAdapter(config.apns));
  if (
    config.push_service_url &&
    canonical_server_origin(config.trusted_ingress_canonical_origin) !== null
  )
    senders.push(new ServiceSender(config.push_service_url));
  if (!senders.length) return null;
  const no_way = { delivered: false, error: 'This home has no way to this phone' };
  return {
    reaches: (phone) => senders.some((sender) => sender.reaches(phone)),
    send: async (delivery, options) =>
      (await senders.find((sender) => sender.reaches(delivery.device))?.send(delivery, options)) ??
      no_way,
    send_live_activity: async (push, options) =>
      (await senders.find((sender) => sender.reaches(push))?.send_live_activity(push, options)) ??
      no_way,
    async close() {
      for (const sender of senders) await sender.close();
    },
  };
}
