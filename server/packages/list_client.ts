import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { ListedPackage, Package } from './contracts.ts';
import { limited_text, PACKAGE_MAX_BYTES } from './logic/limits.ts';
import { package_summary } from './logic/summary.ts';

const REQUEST_LIMIT_MS = 10_000;
/** The service sends at most 1,000 cards, and the largest card has 4,436 bytes. */
const LIST_MAX_BYTES = 5 * 1024 * 1024;
const ANSWER_MAX_BYTES = 2 * PACKAGE_MAX_BYTES;
const LIST_KEPT_MS = 60_000;

const unavailable = (message: string, detail = {}, options?: ErrorOptions) =>
  new PlannerError('package_list_unavailable', message, detail, options);
async function request(
  base: string,
  path: string,
  init: RequestInit = {},
  max_bytes = ANSWER_MAX_BYTES,
): Promise<unknown> {
  if (!base) throw unavailable('This Regular Staff installation has no list of ready Managers.');
  let response: Response;
  let text: string | null;
  try {
    response = await fetch(base + path, { ...init, signal: AbortSignal.timeout(REQUEST_LIMIT_MS) });
    text = await limited_text(response.body, max_bytes);
  } catch (cause) {
    throw unavailable(
      'The list of ready Managers did not answer. Try again later.',
      { answered: false },
      { cause },
    );
  }
  if (text === null) throw unavailable('The answer from the list of ready Managers is too large.');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (cause) {
    throw unavailable('The list of ready Managers sent an answer that is not JSON.', {}, { cause });
  }
  if (response.ok) return body;
  const reason =
    is_record(body) && typeof body.error === 'string'
      ? body.error
      : 'The list of ready Managers refused the request.';
  if (response.status >= 500) throw unavailable(reason);
  throw new PlannerError(response.status === 404 ? 'not_found' : 'validation', reason);
}
async function fetch_list(base: string): Promise<ListedPackage[]> {
  const body = await request(base, '/packages', {}, LIST_MAX_BYTES);
  const rows = is_record(body) && Array.isArray(body.packages) ? body.packages : [];
  return rows.flatMap((row: unknown) => {
    if (!is_record(row) || typeof row.id !== 'string') return [];
    const summary = package_summary({
      ...row,
      ticket_types: Array.isArray(row.ticket_types)
        ? row.ticket_types.map((label) => ({ definition: { label } }))
        : null,
    });
    return summary ? [{ id: row.id, official: row.official === true, ...summary }] : [];
  });
}
let kept: { base: string; until: number; list: Promise<ListedPackage[]> } | null = null;
export function read_list(base: string): Promise<ListedPackage[]> {
  if (kept?.base === base && performance.now() < kept.until) return kept.list;
  const entry = { base, until: performance.now() + LIST_KEPT_MS, list: fetch_list(base) };
  kept = entry;
  entry.list.catch(() => {
    if (kept === entry) kept = null;
  });
  return entry.list;
}
export async function read_listed(
  base: string,
  id: string,
): Promise<{ official: boolean; package: unknown }> {
  const body = await request(base, `/packages/${encodeURIComponent(id)}`);
  if (!is_record(body)) throw unavailable('The list sent an answer without a ready Manager.');
  return { official: body.official === true, package: body.package };
}
export async function publish_to_list(
  base: string,
  id: string,
  key: string,
  value: Package,
): Promise<void> {
  try {
    await request(base, `/packages/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(value),
    });
  } catch (error) {
    // The service can save the package and still not answer in time.
    if (error instanceof PlannerError && error.detail.answered === false)
      throw unavailable(
        'The list did not answer. The Manager’s draft can already be public. Publish it again to replace the same entry.',
        {},
        { cause: error },
      );
    throw error;
  } finally {
    kept = null;
  }
}
