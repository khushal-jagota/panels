import { createHash } from 'node:crypto';
import { NO_ANSWER, SIGNED_OUT, type FailedAction } from '../../../connections/contracts.ts';
import { is_record } from '../../../core/records.ts';
import type { CannotTell, NotNow, Refused, Speak } from '../contracts.ts';

export type Row = Record<string, unknown>;
export const row = (value: unknown): Row => (is_record(value) ? value : {});
export const rows = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter(is_record) : [];
export const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const id_for = (key: string) => createHash('sha256').update(key).digest('hex');
export const refused = (why: string): Refused => ({ is: 'refused', why });
export const later: NotNow = { is: 'try_later', after_seconds: null };
export const unclear: CannotTell = { is: 'cannot_tell' };

export class Failure extends Error {
  readonly status: number | null;
  readonly answer: NotNow | Refused | CannotTell;
  constructor(status: number | null, message: string, answer: NotNow | Refused | CannotTell) {
    super(message);
    this.status = status;
    this.answer = answer;
  }
}
export function stop(why: string): never {
  throw new Failure(null, why, refused(why));
}
export function failure(e: unknown) {
  if (e instanceof Failure) return e.answer;
  throw e;
}
export function unavailable(e: unknown): NotNow {
  const result = failure(e);
  return result.is === 'signed_out' || result.is === 'try_later' ? result : later;
}
export function missing(e: unknown) {
  return e instanceof Failure && (e.status === 404 || e.status === 410);
}
function classify({ code, message, status, headers }: FailedAction, writing: boolean) {
  const reason = code + ' ' + message;
  if (
    code === SIGNED_OUT ||
    status === 401 ||
    /authError|invalid credentials|insufficient authentication scopes|insufficientPermissions/i.test(
      reason,
    )
  )
    return { is: 'signed_out' } as const;
  if (code === NO_ANSWER || status === 408) return writing ? unclear : later;
  if (status === 429 || /rate.?limit|quota|usageLimits|limitExceeded/i.test(reason)) {
    const delay = headers['retry-after'];
    const seconds = /^\d+$/.test(delay)
      ? Number(delay)
      : Math.ceil((Date.parse(delay) - Date.now()) / 1000);
    return {
      is: 'try_later' as const,
      after_seconds: Number.isFinite(seconds) ? Math.max(0, seconds) : null,
    };
  }
  if (status !== null && status >= 500) return writing ? unclear : later;
  if (!writing && ![400, 403, 404, 410].includes(status ?? 0)) return later;
  return refused(message);
}

export async function ask(
  speak: Speak,
  tool: string,
  input: Row = {},
  writing = false,
): Promise<Row> {
  const result = await speak.request({ tool, input });
  if (result.state === 'done') return row(result.result);
  throw new Failure(result.status, result.message, classify(result, writing));
}

export async function all(speak: Speak, tool: string, input: Row) {
  const found: Row[] = [];
  let pageToken: string | null = null;
  do {
    const page: Row = await ask(speak, tool, pageToken ? { ...input, pageToken } : input);
    found.push(...rows(page.items));
    pageToken = text(page.nextPageToken);
  } while (pageToken);
  return found;
}
