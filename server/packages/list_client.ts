/** The list service: every package that a person published, from any Panels. */
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { ListedPackage, Package } from './contracts.ts';
import { package_summary } from './logic/summary.ts';

const REQUEST_LIMIT_MS = 10_000;

async function request(base: string, path: string, init: RequestInit = {}): Promise<unknown> {
  if (!base)
    throw new PlannerError('package_list_unavailable', 'This Panels has no list of packages.');
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(base + path, { ...init, signal: AbortSignal.timeout(REQUEST_LIMIT_MS) });
    body = await response.json();
  } catch (cause) {
    throw new PlannerError(
      'package_list_unavailable',
      'The list of packages did not answer. Try again later.',
      {},
      { cause },
    );
  }
  if (response.ok) return body;
  const reason =
    is_record(body) && typeof body.error === 'string'
      ? body.error
      : 'The list of packages refused the request.';
  throw new PlannerError(
    response.status === 404 ? 'not_found' : 'package_list_unavailable',
    reason,
  );
}
/** An entry that this Panels cannot show is left out. It never hides the others. */
export async function read_list(base: string): Promise<ListedPackage[]> {
  const body = await request(base, '/packages');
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
export async function read_listed(
  base: string,
  id: string,
): Promise<{ official: boolean; package: unknown }> {
  const body = await request(base, `/packages/${encodeURIComponent(id)}`);
  if (!is_record(body))
    throw new PlannerError(
      'package_list_unavailable',
      'The list sent an answer without a package.',
    );
  return { official: body.official === true, package: body.package };
}
export async function publish_to_list(
  base: string,
  id: string,
  key: string,
  value: Package,
): Promise<void> {
  await request(base, `/packages/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(value),
  });
}
