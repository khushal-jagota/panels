/** Turns one request of a home into one request to Apple. A home cannot send open words. */
import {
  answer,
  bad_request,
  bearer,
  count_today,
  DAY_MS,
  day_of,
  exact_fields,
  hash_of,
  is_whole,
  json_body,
  log_fault,
  unavailable,
} from './common.ts';
import type { AppleRequest, Database, SendAnswer, Services } from './contracts.ts';
import type { AddressKind } from './passes.ts';

export const APP_TOPIC = 'com.khushaljagota.panels';
export const CARD_TOPIC = `${APP_TOPIC}.push-type.liveactivity`;
const SENDS_PER_DAY = 500;
/** A card must always be able to end. */
const EXTRA_ENDS = 50;
const PAUSE_MS = DAY_MS;
const REMEMBERED_MS = 7 * DAY_MS;
const CARD_LIFETIME_SECONDS = 3600;
/** The clock of a home can be a little ahead. */
const CLOCK_SECONDS = 300;
const LATEST_EXPIRY_SECONDS = 24 * 3600;
/** The version, the nonce and the check add 29 bytes to a filled message. */
const SEALED_BYTES = [1024, 2048, 2800].map((filled) => filled + 29);
/** The mark of a subject, or the ID of a refused reply that the phone must find again. */
const REPLACE_ID = /^(?:[a-f0-9]{64}|reply-failed-[A-Za-z0-9_-]{1,51})$/;
const WRONG_TOKEN = ['BadDeviceToken', 'DeviceTokenNotForTopic'];
/** Apple says 400 for these too, but the form of the request was correct. */
const NOT_OUR_FORM = ['TopicDisallowed', 'IdleTimeout'];

interface AddressRow {
  pass_id: string;
  kind: AddressKind;
  token: string;
  used_on: string;
  proven: number;
  paused_until: number | null;
}
interface Push {
  address_kind: AddressKind;
  ends: boolean;
  build(row: AddressRow): Omit<AppleRequest, 'proven'>;
}

function sealed_size(value: unknown): number | null {
  if (typeof value !== 'string' || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    return null;
  return (value.length / 4) * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
}
function read_alert(value: unknown, now_seconds: number): Push | null {
  const body = exact_fields(value, ['kind', 'sealed', 'replace_id', 'expires_at', 'urgent']);
  if (!body || !SEALED_BYTES.includes(sealed_size(body.sealed) ?? 0)) return null;
  const { sealed, replace_id, expires_at, urgent } = body;
  if (typeof replace_id !== 'string' || !REPLACE_ID.test(replace_id)) return null;
  if (typeof urgent !== 'boolean') return null;
  if (!is_whole(expires_at, 1, now_seconds + LATEST_EXPIRY_SECONDS)) return null;
  return {
    address_kind: 'alert',
    ends: false,
    build: (row) => ({
      token: row.token,
      topic: APP_TOPIC,
      push_type: 'alert',
      expiration: expires_at,
      collapse_id: replace_id,
      payload: JSON.stringify({
        aps: {
          alert: { title: 'Regular Staff', body: 'Something needs you.' },
          sound: 'default',
          'mutable-content': 1,
          ...(urgent ? { 'interruption-level': 'time-sensitive' } : {}),
        },
        pass: row.pass_id,
        sealed,
      }),
    }),
  };
}
function read_card(value: unknown, now_seconds: number): Push | null {
  const body = exact_fields(value, ['kind', 'count', 'skipped', 'generation', 'at']);
  if (!body) return null;
  const { kind, count, skipped, generation, at } = body;
  if (!is_whole(count, 0, 99_999) || !is_whole(skipped, 0, 99_999)) return null;
  if (!is_whole(generation, 0, Number.MAX_SAFE_INTEGER)) return null;
  if (!is_whole(at, 1, now_seconds + CLOCK_SECONDS)) return null;
  // Same form as live_activity_payload in server/notifications/live_activity.ts.
  const aps = {
    timestamp: at,
    event: kind,
    'content-state': { count, skipped },
    ...(kind === 'start'
      ? {
          'attributes-type': 'ReviewActivityAttributes',
          attributes: { generation },
          alert: { title: 'Review', body: 'Ready to review.' },
          'input-push-token': 1,
        }
      : {}),
    ...(kind === 'end' ? { 'dismissal-date': at - 1 } : {}),
  };
  return {
    address_kind: kind === 'start' ? 'card_start' : 'card_update',
    ends: kind === 'end',
    build: (row) => ({
      token: row.token,
      topic: CARD_TOPIC,
      push_type: 'liveactivity',
      expiration: now_seconds + CARD_LIFETIME_SECONDS,
      payload: JSON.stringify({ aps }),
    }),
  };
}
function read_push(value: unknown, now_seconds: number): Push | null {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === 'alert') return read_alert(value, now_seconds);
  return kind === 'start' || kind === 'update' || kind === 'end'
    ? read_card(value, now_seconds)
    : null;
}

export async function send(request: Request, services: Services, now: number): Promise<Response> {
  const { database } = services;
  const address = bearer(request);
  const push = address && read_push(await json_body(request), Math.floor(now / 1000));
  if (!push) return bad_request();
  const hash = await hash_of(address);
  const row = await database
    .prepare(
      `SELECT a.pass_id, a.kind, a.token, a.paused_until, p.used_on, p.proven
      FROM addresses a JOIN passes p ON p.id = a.pass_id WHERE a.hash = ? AND p.deleted = 0`,
    )
    .bind(hash)
    .first<AddressRow>();
  if (!row) return answer(410, 'gone');
  if (row.kind !== push.address_kind) return bad_request();
  if (row.paused_until !== null && row.paused_until > now)
    return unavailable(Math.ceil((row.paused_until - now) / 1000));
  // A refused send does not count, so ends keep their place.
  const most = SENDS_PER_DAY + (push.ends ? EXTRA_ENDS : 0);
  if (!(await count_today(database, await hash_of(row.token), most, now)))
    return answer(429, 'limit', { retry_after: Math.ceil((DAY_MS - (now % DAY_MS)) / 1000) });

  let result: SendAnswer;
  try {
    result = await services.send({ ...push.build(row), proven: row.proven === 1 });
  } catch {
    log_fault('sender', 0);
    return unavailable();
  }
  if (result.status === 200) {
    try {
      await mark_used(database, hash, row, now);
    } catch {
      // Apple has the message, so the home must not send it again.
      log_fault('database', 0);
    }
    return answer(200, 'sent');
  }
  if (result.status === 410) {
    // A phone that renewed after that time is alive, and its address stays.
    await database
      .prepare('DELETE FROM addresses WHERE hash = ? AND token = ? AND renewed_at <= ?')
      .bind(hash, row.token, result.dead_at ?? now)
      .run();
    return answer(
      410,
      'gone',
      result.dead_at === null ? {} : { invalidated_at_ms: result.dead_at },
    );
  }
  log_fault('apple', `${result.status} ${result.reason ?? ''}`.trim());
  if (result.status === 400 && WRONG_TOKEN.includes(result.reason ?? ''))
    return wrong_token(database, hash, row, result.sends_ok, now);
  if (
    result.status === 413 ||
    (result.status === 400 && !NOT_OUR_FORM.includes(result.reason ?? ''))
  )
    return bad_request();
  return unavailable();
}

async function mark_used(
  database: Database,
  hash: string,
  row: AddressRow,
  now: number,
): Promise<void> {
  const today = day_of(now);
  if (row.used_on < today || !row.proven)
    await database
      .prepare('UPDATE passes SET used_on = ?, proven = 1 WHERE id = ?')
      .bind(today, row.pass_id)
      .run();
  if (row.paused_until !== null)
    await database
      .prepare('UPDATE addresses SET paused_until = NULL WHERE hash = ? AND token = ?')
      .bind(hash, row.token)
      .run();
}
/** A false token, or a wrong setting of ours. Only a second answer after a pause deletes it. */
async function wrong_token(
  database: Database,
  hash: string,
  row: AddressRow,
  sends_ok: boolean,
  now: number,
): Promise<Response> {
  const paused_before = row.paused_until !== null;
  if (paused_before && sends_ok && !(await looks_like_our_fault(database, now))) {
    await database
      .prepare('DELETE FROM addresses WHERE hash = ? AND token = ?')
      .bind(hash, row.token)
      .run();
    return answer(410, 'gone');
  }
  await database
    .prepare('UPDATE addresses SET paused_until = ? WHERE hash = ? AND token = ?')
    .bind(now + PAUSE_MS, hash, row.token)
    .run();
  return unavailable(PAUSE_MS / 1000);
}
/**
 * Pauses that start together also end together, so this counts each address that paused in the last
 * days and had no accepted message since. Two are enough to keep the addresses.
 */
async function looks_like_our_fault(database: Database, now: number): Promise<boolean> {
  const since = now + PAUSE_MS - REMEMBERED_MS;
  const { every, paused } = await count_pauses(database, 'SELECT * FROM addresses', since);
  return paused > 1 && paused * 20 > every;
}
/** For the alarm. Only proven passes count, because anyone can send a false token. */
export async function pauses_ok(database: Database, now: number): Promise<boolean> {
  const { every, paused } = await count_pauses(
    database,
    'SELECT a.* FROM addresses a JOIN passes p ON p.id = a.pass_id WHERE p.proven = 1',
    now,
  );
  return paused <= 5 || paused * 20 <= every;
}
async function count_pauses(database: Database, addresses: string, since: number) {
  const counted = await database
    .prepare(
      `SELECT COUNT(*) AS every, COALESCE(SUM(paused_until > ?), 0) AS paused FROM (${addresses})`,
    )
    .bind(since)
    .first<{ every: number; paused: number }>();
  return counted!;
}
