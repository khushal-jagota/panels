/** Which address leads to which Apple token. A phone makes, renews and deletes its own passes. */
import {
  answer,
  APPLE_TOKEN,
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
import type { Database, Services } from './contracts.ts';
import { proves } from './proofs.ts';

export const ADDRESS_KINDS = ['alert', 'card_start', 'card_update'] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];
const PASSES_PER_PHONE = 10;
const UNUSED_DAYS = 90;
/** For all phones together: new, renewed and deleted passes. */
const ALL_PASS_CHANGES = { subject: 'all pass changes', most: 10_000 };
/** For one phone. Far above a normal day. Renewals do not count. */
const NEW_PASSES_PER_DAY = 50;

interface Pair {
  kind: AddressKind;
  hash: string;
  token: string;
}
interface PassRow {
  key_hash: string;
  phone: string;
  revision: number;
  deleted: number;
}

interface GivenPass {
  revision: number;
  proof: string | undefined;
  /** The hash of the alert token. Only this token is proven, so it alone says which phone it is. */
  phone: string;
  pairs: Pair[];
}

async function read_pass(value: unknown): Promise<GivenPass | null> {
  const body = exact_fields(value, ['revision', 'addresses'], ['proof']);
  const given = body && exact_fields(body.addresses, ['alert'], ['card_start', 'card_update']);
  if (!given || !is_whole(body.revision, 1, Number.MAX_SAFE_INTEGER)) return null;
  const { revision, proof } = body;
  if (proof !== undefined && !(typeof proof === 'string' && SECRET.test(proof))) return null;
  const pairs: Pair[] = [];
  for (const kind of ADDRESS_KINDS) {
    if (!(kind in given)) continue;
    const pair = exact_fields(given[kind], ['address', 'token']);
    if (!pair || typeof pair.address !== 'string' || typeof pair.token !== 'string') return null;
    if (!SECRET.test(pair.address) || !APPLE_TOKEN.test(pair.token)) return null;
    pairs.push({ kind, hash: await hash_of(pair.address), token: pair.token });
  }
  const distinct = (field: 'hash' | 'token') => new Set(pairs.map((pair) => pair[field])).size;
  if (distinct('hash') !== pairs.length || distinct('token') !== pairs.length) return null;
  return { revision, proof, phone: await hash_of(pairs[0].token), pairs };
}

const find_pass = (database: Database, id: string) =>
  database
    .prepare('SELECT key_hash, phone, revision, deleted FROM passes WHERE id = ?')
    .bind(id)
    .first<PassRow>();

export async function put_pass(
  request: Request,
  { database, proof_key }: Services,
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
  // A late renewal cannot bring back a pass whose mark is gone too.
  if (known ? known.deleted : pass.revision > 1) return answer(410, 'deleted');
  const stored = await database
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM addresses WHERE pass_id = ?) AS total,
        COALESCE(SUM(a.pass_id = ? AND a.kind = n.value->>'kind' AND a.token = n.value->>'token'), 0) AS same,
        COALESCE(SUM(a.pass_id <> ?), 0) AS foreign_pass
      FROM json_each(?) n JOIN addresses a ON a.hash = n.value->>'hash'`,
    )
    .bind(id, id, id, pairs)
    .first<{ total: number; same: number; foreign_pass: number }>();
  if (stored!.foreign_pass) return bad_request();
  if (known && known.revision >= pass.revision)
    // The phone did not get the first answer, and asks again.
    return known.revision === pass.revision &&
      stored!.same === pass.pairs.length &&
      stored!.same === stored!.total
      ? answer(200, 'saved')
      : answer(409, 'old_revision', { revision: known.revision });

  if (known?.phone !== pass.phone && !(await proves(proof_key, pass.pairs[0].token, pass.proof)))
    return answer(403, 'proof_needed');
  const new_passes = { subject: `new passes:${pass.phone}`, most: NEW_PASSES_PER_DAY };
  const refused = await count_today(
    database,
    now,
    ALL_PASS_CHANGES,
    known ? undefined : new_passes,
  );
  if (refused) return refused;

  // Revisions start at one. Only the winning transaction sees zero until its last statement.
  const taken = 'EXISTS (SELECT 1 FROM passes WHERE id = ? AND revision = 0)';
  const [saved] = await database.batch([
    database
      .prepare(
        `INSERT INTO passes(id, key_hash, revision, phone, renewed_at, used_on) VALUES(?, ?, 0, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, phone = excluded.phone, renewed_at = excluded.renewed_at, used_on = excluded.used_on
        WHERE key_hash = excluded.key_hash AND deleted = 0 AND revision < ?
        RETURNING id`,
      )
      .bind(id, key_hash, pass.phone, now, day_of(now), pass.revision),
    // An address that stays keeps its pause.
    database
      .prepare(
        `DELETE FROM addresses WHERE pass_id = ? AND ${taken} AND NOT EXISTS (
          SELECT 1 FROM json_each(?) n WHERE n.value->>'hash' = addresses.hash
          AND n.value->>'kind' = addresses.kind AND n.value->>'token' = addresses.token)`,
      )
      .bind(id, id, pairs),
    database
      .prepare(
        `INSERT INTO addresses(hash, pass_id, kind, token, renewed_at)
        SELECT n.value->>'hash', ?, n.value->>'kind', n.value->>'token', ? FROM json_each(?) n WHERE ${taken}
        ON CONFLICT(hash) DO UPDATE SET renewed_at = excluded.renewed_at WHERE pass_id = excluded.pass_id`,
      )
      .bind(id, now, pairs, id),
    // One phone has at most ten passes. This closes the ones with the oldest renewal.
    database
      .prepare(
        `UPDATE passes SET deleted = 1 WHERE ${taken} AND id IN (SELECT id FROM passes WHERE phone = ? AND deleted = 0
          ORDER BY renewed_at DESC, id = ? DESC LIMIT -1 OFFSET ?)`,
      )
      .bind(id, pass.phone, id, PASSES_PER_PHONE),
    database
      .prepare(
        `DELETE FROM addresses WHERE ${taken} AND pass_id IN (SELECT id FROM passes WHERE phone = ? AND deleted = 1)`,
      )
      .bind(id, pass.phone),
    database
      .prepare('UPDATE passes SET revision = ? WHERE id = ? AND revision = 0')
      .bind(pass.revision, id),
  ]);
  // Another request changed this pass in the same moment. The phone asks again.
  return saved.results.length ? answer(200, 'saved') : unavailable(1);
}

export async function delete_pass(
  request: Request,
  { database }: Services,
  id: string,
  now: number,
): Promise<Response> {
  const key = bearer(request);
  if (!key) return bad_request();
  const key_hash = await hash_of(key);
  // A home gets an address only after its pass was saved, so an unknown pass gives no right.
  const known = await find_pass(database, id);
  if (!known) return answer(200, 'deleted');
  if (known.key_hash !== key_hash) return answer(403, 'wrong_key');
  const refused = await count_today(database, now, ALL_PASS_CHANGES);
  if (refused) return refused;
  const [marked] = await database.batch([
    database
      .prepare(
        `UPDATE passes SET deleted = 1, renewed_at = ?, used_on = ? WHERE id = ? AND key_hash = ?
        RETURNING id`,
      )
      .bind(now, day_of(now), id, key_hash),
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
  const oldest = day_of(now - UNUSED_DAYS * DAY_MS);
  await database.batch([
    database.prepare('DELETE FROM counts WHERE day < ?').bind(day_of(now)),
    database
      .prepare(`DELETE FROM addresses WHERE pass_id IN (SELECT id FROM passes WHERE used_on < ?)`)
      .bind(oldest),
    database.prepare('DELETE FROM passes WHERE used_on < ?').bind(oldest),
  ]);
}
