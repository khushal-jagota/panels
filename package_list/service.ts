import catalog from '../server/connections/catalog/services.json' with { type: 'json' };
import { PlannerError } from '../server/core/contracts.ts';
import { limited_text, PACKAGE_MAX_BYTES } from '../server/packages/logic/limits.ts';
import { parse_package } from '../server/packages/logic/package.ts';
import { package_summary } from '../server/packages/logic/summary.ts';
import { OFFICIAL_PACKAGES } from '../server/packages/official.ts';

const services = new Set(catalog.services.map((item) => item.service));

export interface PackageDatabase {
  prepare(sql: string): PackageStatement;
}
interface PackageStatement {
  bind(...values: unknown[]): PackageStatement;
  first<Row>(): Promise<Row | null>;
  all<Row>(): Promise<{ results: Row[] }>;
  run(): Promise<unknown>;
}
const PUBLISHES_PER_DAY = 10;
const LISTED_PACKAGES = 1000;
const PACKAGE_PATH = /^\/packages\/([a-z0-9-]{1,64})$/;
// Longer than any official id, so nobody can publish over an official package.
const PUBLISHED_ID = /^[a-f0-9]{24}$/;

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, {
    status,
    // A browser page can read but not publish, because no answer offers PUT.
    headers: { 'access-control-allow-origin': '*', ...headers },
  });
const refuse = (status: number, error: string) => answer(status, { error });
const CACHED = { 'cache-control': 'public, max-age=60' };

const official = OFFICIAL_PACKAGES.map(({ id, package: value }) => ({
  id,
  official: true,
  ...package_summary(value)!,
}));

async function list(database: PackageDatabase): Promise<Response> {
  const { results } = await database
    .prepare(
      'SELECT id, summary FROM packages WHERE removed = 0 ORDER BY published_at DESC LIMIT ?',
    )
    .bind(LISTED_PACKAGES)
    .all<{ id: string; summary: string }>();
  const published = results.map(({ id, summary }) => ({
    ...JSON.parse(summary),
    id,
    official: false,
  }));
  return answer(200, { packages: [...official, ...published] }, CACHED);
}
async function read(database: PackageDatabase, id: string): Promise<Response> {
  const shipped = OFFICIAL_PACKAGES.find((entry) => entry.id === id);
  if (shipped) return answer(200, { id, official: true, package: shipped.package }, CACHED);
  const row = await database
    .prepare('SELECT package FROM packages WHERE id = ? AND removed = 0')
    .bind(id)
    .first<{ package: string }>();
  return row
    ? answer(200, { id, official: false, package: JSON.parse(row.package) }, CACHED)
    : refuse(404, 'This Manager is not on the list of ready Managers.');
}
/** One network owns a whole IPv6 /64, so only that half counts. */
function sender_address(address: string): string {
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.toLowerCase().split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - start.length - end.length);
  return [...start, ...Array<string>(zeros).fill('0'), ...end]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}
const day_of = (now: number) => new Date(now).toISOString().slice(0, 10);

async function publish(
  request: Request,
  database: PackageDatabase,
  id: string,
  now: number,
): Promise<Response> {
  const key = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!key || !PUBLISHED_ID.test(id))
    return refuse(400, 'Publish a Manager’s draft from Regular Staff.');
  const sender = sender_address(request.headers.get('cf-connecting-ip') ?? 'unknown');
  const count = await database
    .prepare(
      'INSERT INTO senders(day, address, publishes) VALUES(?, ?, 1) ON CONFLICT(day, address) DO UPDATE SET publishes = publishes + 1 RETURNING publishes',
    )
    .bind(day_of(now), sender)
    .first<{ publishes: number }>();
  if (count!.publishes > PUBLISHES_PER_DAY)
    return refuse(
      429,
      `You can publish ${PUBLISHES_PER_DAY} times in one day. Try again tomorrow.`,
    );
  const text = await limited_text(request.body, PACKAGE_MAX_BYTES);
  if (text === null)
    return refuse(413, `A package can have at most ${PACKAGE_MAX_BYTES / 1024} KB.`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse(400, 'The Manager’s draft is not JSON.');
  }
  try {
    value = parse_package(value, false, services);
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    return refuse(400, error.message);
  }
  const summary = package_summary(value);
  if (!summary) return refuse(400, 'The list cannot show this ready Manager.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const key_hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const saved = await database
    .prepare(
      `INSERT INTO packages(id, key_hash, summary, package, published_at) VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET summary = excluded.summary, package = excluded.package, published_at = excluded.published_at
       WHERE packages.key_hash = excluded.key_hash AND packages.removed = 0 RETURNING id`,
    )
    .bind(id, key_hash, JSON.stringify(summary), JSON.stringify(value), now)
    .first<{ id: string }>();
  if (saved) return answer(200, { id });
  const own = await database
    .prepare('SELECT 1 AS own FROM packages WHERE id = ? AND key_hash = ?')
    .bind(id, key_hash)
    .first<{ own: number }>();
  return own
    ? refuse(
        410,
        'This entry was removed from the list. Its author cannot publish it again. Another Manager can publish a new draft.',
      )
    : refuse(403, 'Another Regular Staff installation published this ready Manager.');
}
export async function respond(
  request: Request,
  database: PackageDatabase,
  now = Date.now(),
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const id = PACKAGE_PATH.exec(pathname)?.[1];
  if (request.method === 'GET' && pathname === '/packages') return list(database);
  if (request.method === 'GET' && id) return read(database, id);
  if (request.method === 'PUT' && id) return publish(request, database, id, now);
  return refuse(404, 'Not found.');
}
export async function forget_senders(database: PackageDatabase, now = Date.now()): Promise<void> {
  await database.prepare('DELETE FROM senders WHERE day < ?').bind(day_of(now)).run();
}
