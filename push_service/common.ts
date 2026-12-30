import { limited_text } from '../server/packages/logic/limits.ts';
import type { Database } from './contracts.ts';

/** The largest correct request is a long alert, with 3,919 bytes. */
const BODY_MAX_BYTES = 4 * 1024;
export const DAY_MS = 24 * 3600 * 1000;
export const day_of = (now: number) => new Date(now).toISOString().slice(0, 10);

export const answer = (status: number, code: string, more: Record<string, unknown> = {}) =>
  Response.json({ code, ...more }, { status, headers: { 'cache-control': 'no-store' } });
export const bad_request = () => answer(400, 'bad_request');
export const unavailable = (retry_after?: number) =>
  answer(503, 'unavailable', retry_after === undefined ? {} : { retry_after });

export const too_many = () => answer(429, 'limit', { retry_after: 60 });

/** The log says what kind of fault it was, and never which phone. */
export const log_fault = (fault: string, status: number | string) =>
  console.warn(JSON.stringify({ fault, status }));

export async function hash_of(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex_of(bytes);
}
export const hex_of = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
export const bytes_of = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
/** Phone keys and addresses have the same form: 32 random bytes in hex. */
export const SECRET = /^[a-f0-9]{64}$/;
export const APPLE_TOKEN = /^(?:[a-f0-9]{2}){32,256}$/;
export function bearer(request: Request): string | null {
  const [scheme, secret = ''] = (request.headers.get('authorization') ?? '').split(' ');
  return scheme === 'Bearer' && SECRET.test(secret) ? secret : null;
}
export type Fields = Record<string, unknown>;
/** Null unless the value is an object with exactly these fields. */
export function exact_fields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Fields | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const names = Object.keys(value);
  const known = names.every((name) => required.includes(name) || optional.includes(name));
  return known && required.every((name) => names.includes(name)) ? (value as Fields) : null;
}
export async function json_body(request: Request): Promise<unknown> {
  const text = await limited_text(request.body, BODY_MAX_BYTES);
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}
export const is_whole = (value: unknown, least: number, most: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most;

const next_day_seconds = (now: number) => Math.ceil((DAY_MS - (now % DAY_MS)) / 1000);
export interface Count {
  subject: string;
  most: number;
}
/**
 * Counts one request for the whole service and for its phone. Null means that it can go on. A
 * refused request counts nowhere and writes nothing, so both checks are in one statement.
 */
export async function count_today(
  database: Database,
  now: number,
  service: Count,
  phone: Count,
): Promise<Response | null> {
  const day = day_of(now);
  const counts = JSON.stringify([service, phone]);
  const counted = await database
    .prepare(
      `INSERT INTO counts(day, subject, total)
      SELECT ?, n.value->>'subject', 1 FROM json_each(?) n WHERE NOT EXISTS (
        SELECT 1 FROM json_each(?) m JOIN counts c ON c.day = ? AND c.subject = m.value->>'subject'
        WHERE c.total >= m.value->>'most')
      ON CONFLICT(day, subject) DO UPDATE SET total = total + 1 RETURNING total`,
    )
    .bind(day, counts, counts, day)
    .first();
  return counted ? null : ((await refused_today(database, now, service, phone)) ?? unavailable(1));
}
/** The answer when one of these totals is reached. It counts nothing. */
export async function refused_today(
  database: Database,
  now: number,
  service: Count,
  phone: Count,
): Promise<Response | null> {
  const total = 'SELECT 1 FROM counts WHERE day = ? AND subject = ? AND total >= ?';
  const day = day_of(now);
  const full = await database
    .prepare(`SELECT EXISTS (${total}) AS service, EXISTS (${total}) AS phone`)
    .bind(day, service.subject, service.most, day, phone.subject, phone.most)
    .first<{ service: number; phone: number }>();
  const retry_after = next_day_seconds(now);
  if (full!.service) return unavailable(retry_after);
  return full!.phone ? answer(429, 'limit', { retry_after }) : null;
}
/** Takes back one count of this day. */
export async function uncount_today(
  database: Database,
  subject: string,
  now: number,
): Promise<void> {
  const own = [day_of(now), subject];
  await database.batch([
    database
      .prepare('UPDATE counts SET total = total - 1 WHERE day = ? AND subject = ?')
      .bind(...own),
    database
      .prepare('DELETE FROM counts WHERE day = ? AND subject = ? AND total <= 0')
      .bind(...own),
  ]);
}
