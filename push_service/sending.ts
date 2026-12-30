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
  uncount_today,
  unavailable,
} from './common.ts';
import type { AppleAnswer, AppleRequest, Database, Services } from './contracts.ts';
import type { AddressKind } from './passes.ts';
import { APP_TOPIC, CARD_TOPIC } from './topics.ts';

/** For all homes together. A send that Apple does not take counts here too. */
const ALL_SENDS_PER_DAY = 30_000;
/** For one phone, all its passes together. */
const SENDS_PER_DAY = 500;
const CARD_STARTS_PER_DAY = 50;
/** A card must always be able to end. */
const EXTRA_ENDS = 50;
const PAUSE_MS = DAY_MS;
const CARD_LIFETIME_SECONDS = 3600;
/** The clock of a home can be a little ahead. */
const CLOCK_SECONDS = 300;
/** The phone and the home have the same limit for the number of a card. */
const GENERATION_AHEAD_SECONDS = 24 * 3600;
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
  phone: string;
  used_on: string;
  paused_until: number | null;
}
interface Push {
  address_kind: AddressKind;
  ends: boolean;
  build(row: AddressRow): Promise<AppleRequest> | AppleRequest;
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
    build: async (row) => ({
      token: row.token,
      topic: APP_TOPIC,
      push_type: 'alert',
      expiration: expires_at,
      // One home cannot replace an alert of another. The phone must find a refused reply again.
      collapse_id: replace_id.startsWith('reply-failed-')
        ? replace_id
        : await hash_of(`${row.pass_id} ${replace_id}`),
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
  if (kind === 'start' && generation > (now_seconds + GENERATION_AHEAD_SECONDS) * 1000) return null;
  if (!is_whole(at, 1, now_seconds + CLOCK_SECONDS)) return null;
  // Same form as live_activity_payload in server/notifications/payload.ts. The phone ends a card of
  // a pass that it does not have.
  const aps = (pass: string) => ({
    timestamp: at,
    event: kind,
    'content-state': { count, skipped },
    ...(kind === 'start'
      ? {
          'attributes-type': 'ReviewActivityAttributes',
          attributes: { generation, pass },
          alert: { title: 'Review', body: 'Ready to review.' },
          'input-push-token': 1,
        }
      : {}),
    ...(kind === 'end' ? { 'dismissal-date': at - 1 } : {}),
  });
  return {
    address_kind: kind === 'start' ? 'card_start' : 'card_update',
    ends: kind === 'end',
    build: (row) => ({
      token: row.token,
      topic: CARD_TOPIC,
      push_type: 'liveactivity',
      expiration: now_seconds + CARD_LIFETIME_SECONDS,
      payload: JSON.stringify({ aps: aps(row.pass_id) }),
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
      `SELECT a.pass_id, a.kind, a.token, a.paused_until, p.used_on, p.phone
      FROM addresses a JOIN passes p ON p.id = a.pass_id WHERE a.hash = ? AND p.deleted = 0`,
    )
    .bind(hash)
    .first<AddressRow>();
  if (!row) return answer(410, 'gone');
  if (row.kind !== push.address_kind) return bad_request();
  if (row.paused_until !== null && row.paused_until > now)
    return unavailable(Math.ceil((row.paused_until - now) / 1000));
  // A refused send does not count, so ends keep their place.
  const most =
    row.kind === 'card_start' ? CARD_STARTS_PER_DAY : SENDS_PER_DAY + (push.ends ? EXTRA_ENDS : 0);
  const subject = `${row.phone}:${row.kind}`;
  const all = { subject: 'all sends', most: ALL_SENDS_PER_DAY };
  const refused = await count_today(database, now, all, { subject, most });
  if (refused) return refused;
  // After a long fault at Apple, a card must still be able to end.
  const failed = async () => {
    await uncount_today(database, subject, now);
    return unavailable();
  };

  let result: AppleAnswer;
  try {
    result = await services.send(await push.build(row));
  } catch {
    log_fault('sender', 0);
    return failed();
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
    return pause(database, hash, row, now);
  if (
    result.status === 413 ||
    (result.status === 400 && !NOT_OUR_FORM.includes(result.reason ?? ''))
  )
    return bad_request();
  // Too many sends to this phone are no fault of Apple.
  return result.reason === 'TooManyRequests' ? unavailable() : failed();
}

async function mark_used(
  database: Database,
  hash: string,
  row: AddressRow,
  now: number,
): Promise<void> {
  const today = day_of(now);
  if (row.used_on < today)
    await database
      .prepare('UPDATE passes SET used_on = ? WHERE id = ?')
      .bind(today, row.pass_id)
      .run();
  if (row.paused_until !== null)
    await database
      .prepare('UPDATE addresses SET paused_until = NULL WHERE hash = ? AND token = ?')
      .bind(hash, row.token)
      .run();
}
/**
 * A false token of a card, or a wrong setting of ours. It never deletes, because Apple names a dead
 * token with another answer.
 */
async function pause(
  database: Database,
  hash: string,
  row: AddressRow,
  now: number,
): Promise<Response> {
  await database
    .prepare('UPDATE addresses SET paused_until = ? WHERE hash = ? AND token = ?')
    .bind(now + PAUSE_MS, hash, row.token)
    .run();
  return unavailable(PAUSE_MS / 1000);
}
/** For the alarm. Only alert tokens are proven, so a pause of one is probably our fault. */
export async function pauses_ok(database: Database, now: number): Promise<boolean> {
  const { every, paused } = (await database
    .prepare(
      `SELECT COUNT(*) AS every, COALESCE(SUM(paused_until > ?), 0) AS paused
      FROM addresses WHERE kind = 'alert'`,
    )
    .bind(now)
    .first<{ every: number; paused: number }>())!;
  return paused <= 5 || paused * 20 <= every;
}
