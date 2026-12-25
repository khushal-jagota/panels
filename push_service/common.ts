import { limited_text } from '../server/packages/logic/limits.ts';
import type { Database } from './contracts.ts';

const BODY_MAX_BYTES = 8 * 1024;
export const DAY_MS = 24 * 3600 * 1000;
export const day_of = (now: number) => new Date(now).toISOString().slice(0, 10);

export const answer = (status: number, code: string, more: Record<string, unknown> = {}) =>
  Response.json({ code, ...more }, { status, headers: { 'cache-control': 'no-store' } });
export const bad_request = () => answer(400, 'bad_request');
export const unavailable = (retry_after?: number) =>
  answer(503, 'unavailable', retry_after === undefined ? {} : { retry_after });

/** The log says what kind of fault it was, and never which phone. */
export const log_fault = (fault: string, status: number | string) =>
  console.warn(JSON.stringify({ fault, status }));

export async function hash_of(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
/** Phone keys and addresses have the same form: 32 random bytes in hex. */
export const SECRET = /^[a-f0-9]{64}$/;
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

/** False when the total of this day is reached. A refused request does not count. */
export async function count_today(
  database: Database,
  subject: string,
  most: number,
  now: number,
): Promise<boolean> {
  const counted = await database
    .prepare(
      `INSERT INTO counts(day, subject, total) VALUES(?, ?, 1)
      ON CONFLICT(day, subject) DO UPDATE SET total = total + 1 WHERE total < ? RETURNING total`,
    )
    .bind(day_of(now), subject, most)
    .first();
  return counted !== null;
}
