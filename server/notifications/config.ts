import type { AppScheme } from '../shared/appAddress.ts';
import { resolve } from 'node:path';
import { APNS_KEY_FILE } from '../core/moved_settings.ts';
import type { APNsConfig } from './contracts.ts';
export const APNS_BATCH_SIZE = 50;
export const NOTIFICATION_FRESHNESS_SECONDS = 300;
export const APNS_DELIVERY_TTL_SECONDS = NOTIFICATION_FRESHNESS_SECONDS;
export const LIVE_ACTIVITY_EXPIRATION_SECONDS = 3600;
export const LIVE_ACTIVITY_RETRY_SECONDS = 60;
export const APNS_MAX_ATTEMPTS = 5;
export const APNS_RETRY_BASE_SECONDS = 30;
export const APNS_TIMEOUT_SECONDS = 10;
/** The daily limit of the service ends at the next day. */
export const PUSH_SERVICE_MAX_WAIT_SECONDS = 24 * 3600;
export const APNS_JWT_LIFETIME_SECONDS = 3000;
export const APNS_PAYLOAD_MAX_BYTES = 4096;
export const NOTIFICATION_LABEL_MAX_CHARS = 60;
export const NOTIFICATION_PREVIEW_MAX_CHARS = 240;
/** A notification holds one name, so each phone gets the one that its app registers. */
export const MESSAGE_REPLY_CATEGORY: Readonly<Record<AppScheme, string>> = {
  regularstaff: 'REGULAR_STAFF_MESSAGE_REPLY',
  panels: 'PANELS_MESSAGE_REPLY',
};
export function load_apns_config(
  env: NodeJS.ProcessEnv = process.env,
  server_root?: string,
  values: Readonly<Record<string, unknown>> = {},
): APNsConfig | null {
  const configured_path = (
    env.REGULAR_STAFF_APNS_KEY_PATH ?? (server_root ? APNS_KEY_FILE : '')
  ).trim();
  const key_path =
    configured_path && server_root ? resolve(server_root, configured_path) : configured_path;
  const key_id = String(env.REGULAR_STAFF_APNS_KEY_ID ?? values.apns_key_id ?? '').trim();
  const team_id = String(env.REGULAR_STAFF_APNS_TEAM_ID ?? values.apns_team_id ?? '').trim();
  const bundle_ids = String(env.REGULAR_STAFF_APNS_BUNDLE_IDS ?? values.apns_bundle_ids ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  return key_path && key_id && team_id && bundle_ids.length
    ? { key_path, key_id, team_id, bundle_ids }
    : null;
}

/** End before ActivityKit's eight-hour limit; replacing an activity needs a phone report. */
export const LIVE_ACTIVITY_LIFETIME_SECONDS = 7.5 * 3600;
/** A card number is the time of its start. The phone and the push service have the same limit. */
export const LIVE_ACTIVITY_GENERATION_AHEAD_SECONDS = 24 * 3600;
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = 'ReviewActivityAttributes';
export const LIVE_ACTIVITY_HISTORY_SECONDS = 7 * 24 * 3600;
export const LIVE_ACTIVITY_HISTORY_LIMIT = 10000;
