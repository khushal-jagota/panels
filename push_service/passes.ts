/** Which address leads to which Apple token. A phone makes, renews and deletes its own passes. */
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
  SECRET,
  unavailable,
} from './common.ts';
import type { Database } from './contracts.ts';

export const ADDRESS_KINDS = ['alert', 'card_start', 'card_update'] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];
const PASSES_PER_TOKEN = 10;
const UNUSED_DAYS = 90;
/** A pass that never got a message through, and that no phone renewed. */
const UNPROVEN_DAYS = 14;
/** Far above a normal day. Renewals do not count, and health shows when it is reached. */
const NEW_PASSES_PER_DAY = 20_000;
const NEW_PASSES = 'new passes';
const APPLE_TOKEN = /^(?:[a-f0-9]{2}){32,256}$/;

interface Pair {
  kind: AddressKind;
  hash: string;
  token: string;
}
interface PassRow {
  key_hash: string;
  revision: number;
  deleted: number;
}

async function read_pass(value: unknown): Promise<{ revision: number; pairs: Pair[] } | null> {
  const body = exact_fields(value, ['revision', 'addresses']);
  const given = body && exact_fields(body.addresses, [], ADDRESS_KINDS);
  if (!given || !is_whole(body.revision, 1, Number.MAX_SAFE_INTEGER)) return null;
  const pairs: Pair[] = [];
  for (const kind of ADDRESS_KINDS) {
    if (!(kind in given)) continue;
    const pair = exact_fields(given[kind], ['address', 'token']);
    if (!pair || typeof pair.address !== 'string' || typeof pair.token !== 'string') return null;
    if (!SECRET.test(pair.address) || !APPLE_TOKEN.test(pair.token)) return null;
    pairs.push({ kind, hash: await hash_of(pair.address), token: pair.token });
  }
  const distinct = (field: 'hash' | 'token') => new Set(pairs.map((pair) => pair[field])).size;
  return pairs.length && distinct('hash') === pairs.length && distinct('token') === pairs.length
    ? { revision: body.revision, pairs }
    : null;
}

const find_pass = (database: Database, id: string) =>
  database
    .prepare('SELECT key_hash, revision, deleted FROM passes WHERE id = ?')
    .bind(id)
    .first<PassRow>();

const count_new_pass = (database: Database, now: number) =>
  count_today(database, NEW_PASSES, NEW_PASSES_PER_DAY, now);
const too_many_passes = () => answer(429, 'limit', { retry_after: 3600 });
export async function new_passes_ok(database: Database, now: number): Promise<boolean> {
  const today = await database
    .prepare('SELECT total FROM counts WHERE day = ? AND subject = ?')
    .bind(day_of(now), NEW_PASSES)
    .first<{ total: number }>();
  return (today?.total ?? 0) < NEW_PASSES_PER_DAY;
}

export async function put_pass(
  request: Request,
  database: Database,
  id: string,
  now: number,
): Promise<Response> {
  const key = bearer(request);
  const pass = key && (await read_pass(await json_body(request)));
  if (!pass) return bad_request();
  const key_hash = await hash_of(key);
  const pairs = JSON.stringify(pass.pairs);
  const known = await find_pass(database, id);
  if (known && known.key_hash !== key_hash) return answer(403, 'wrong_key');
  if (known?.deleted) return answer(410, 'deleted');
  const stored = await database
    .prepare(
      `SELECT
        COALESCE(SUM(a.pass_id = ? AND a.kind = n.value->>'kind' AND a.token = n.value->>'token'), 0) AS same,
        COALESCE(SUM(a.pass_id <> ?), 0) AS foreign_pass
      FROM json_each(?) n JOIN addresses a ON a.hash = n.value->>'hash'`,
    )
    .bind(id, id, pairs)
    .first<{ same: number; foreign_pass: number }>();
  if (stored!.foreign_pass) return bad_request();
  if (known && known.revision >= pass.revision)
    // The phone did not get the first answer, and asks again.
    return known.revision === pass.revision && stored!.same === pass.pairs.length
      ? answer(200, 'saved')
      : answer(409, 'old_revision', { revision: known.revision });

  if (!known && !(await count_new_pass(database, now))) return too_many_passes();

  // One transaction. The later statements act only if the first one took this revision.
  const taken =
    'EXISTS (SELECT 1 FROM passes WHERE id = ? AND key_hash = ? AND revision = ? AND deleted = 0)';
  const own = [id, key_hash, pass.revision];
  const [saved] = await database.batch([
    database
      .prepare(
        `INSERT INTO passes(id, key_hash, revision, renewed_at, used_on) VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, renewed_at = excluded.renewed_at, used_on = excluded.used_on
        WHERE key_hash = excluded.key_hash AND deleted = 0 AND revision < excluded.revision
        RETURNING id`,
      )
      .bind(...own, now, day_of(now)),
    // An address that stays keeps its pause.
    database
      .prepare(
        `DELETE FROM addresses WHERE pass_id = ? AND ${taken} AND NOT EXISTS (
          SELECT 1 FROM json_each(?) n WHERE n.value->>'hash' = addresses.hash
          AND n.value->>'kind' = addresses.kind AND n.value->>'token' = addresses.token)`,
      )
      .bind(id, ...own, pairs),
    database
      .prepare(
        `INSERT INTO addresses(hash, pass_id, kind, token, renewed_at)
        SELECT n.value->>'hash', ?, n.value->>'kind', n.value->>'token', ? FROM json_each(?) n WHERE ${taken}
        ON CONFLICT(hash) DO UPDATE SET renewed_at = excluded.renewed_at WHERE pass_id = excluded.pass_id`,
      )
      .bind(id, now, pairs, ...own),
    // One token has at most ten passes. This closes the pass with the oldest renewal.
    database
      .prepare(
        `UPDATE passes SET deleted = 1 WHERE id IN (SELECT pass_id FROM (
          SELECT pass_id, ROW_NUMBER() OVER (PARTITION BY token ORDER BY renewed_at DESC, pass_id = ? DESC) AS place
          FROM addresses WHERE token IN (SELECT value->>'token' FROM json_each(?))
        ) WHERE place > ?)`,
      )
      .bind(id, pairs, PASSES_PER_TOKEN),
    database
      .prepare(
        `DELETE FROM addresses WHERE pass_id IN (SELECT a.pass_id FROM addresses a JOIN passes p ON p.id = a.pass_id
          WHERE p.deleted = 1 AND a.token IN (SELECT value->>'token' FROM json_each(?)))`,
      )
      .bind(pairs),
  ]);
  // Another request changed this pass in the same moment. The phone asks again.
  return saved.results.length ? answer(200, 'saved') : unavailable(1);
}

export async function delete_pass(
  request: Request,
  database: Database,
  id: string,
  now: number,
): Promise<Response> {
  const key = bearer(request);
  if (!key) return bad_request();
  const key_hash = await hash_of(key);
  if (!(await find_pass(database, id)) && !(await count_new_pass(database, now)))
    return too_many_passes();
  // A pass that never arrived also gets its mark, so that a late request cannot make it.
  const [marked] = await database.batch([
    database
      .prepare(
        `INSERT INTO passes(id, key_hash, revision, renewed_at, used_on, deleted) VALUES(?, ?, 0, ?, ?, 1)
        ON CONFLICT(id) DO UPDATE SET deleted = 1, renewed_at = excluded.renewed_at, used_on = excluded.used_on
        WHERE key_hash = excluded.key_hash RETURNING id`,
      )
      .bind(id, key_hash, now, day_of(now)),
    database
      .prepare(
        'DELETE FROM addresses WHERE pass_id = ? AND EXISTS (SELECT 1 FROM passes WHERE id = ? AND deleted = 1)',
      )
      .bind(id, id),
  ]);
  return marked.results.length ? answer(200, 'deleted') : answer(403, 'wrong_key');
}

/** The daily job. A deleted pass keeps its mark for the same time. */
export async function clean_up(database: Database, now: number): Promise<void> {
  const old = 'used_on < CASE proven WHEN 1 THEN ? ELSE ? END';
  const days = [UNUSED_DAYS, UNPROVEN_DAYS].map((count) => day_of(now - count * DAY_MS));
  await database.batch([
    database.prepare('DELETE FROM counts WHERE day < ?').bind(day_of(now)),
    database
      .prepare(`DELETE FROM addresses WHERE pass_id IN (SELECT id FROM passes WHERE ${old})`)
      .bind(...days),
    database.prepare(`DELETE FROM passes WHERE ${old}`).bind(...days),
  ]);
}
