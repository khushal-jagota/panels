// Offline migration of the old saved-key rows. Keep original values in memory only.
import { statSync, readFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { connection_keys_step } from '../../server/core/database/schema_steps/ts_20270213_connection_keys.ts';
import { move_old_values } from '../../server/connections/keys/old_store.ts';
import { list_metadata, read_secret } from '../../server/connections/keys/data.ts';
import { Vault } from '../../server/connections/vault.ts';

const base = fileURLToPath(new URL('../../.release-checks', import.meta.url));
if (
  (statSync(base).mode & 0o077) !== 0 ||
  realpathSync(base) !== base ||
  !/^lo$/u.test(
    readFileSync('/proc/net/dev', 'utf8')
      .trim()
      .split('\n')
      .slice(2)
      .map((row) => row.split(':')[0].trim())
      .join(','),
  )
)
  throw Error('Expected private rehearsal');
const Sqlite = createRequire(new URL('../../server/package.json', import.meta.url))(
  'better-sqlite3',
);
const root = mkdtempSync(join(base, 'key-test-'));
try {
  const source = resolve(process.argv[2]);
  const old = new Sqlite(join(source, 'planner.db'), { readonly: true, fileMustExist: true });
  const rows = old
    .prepare(
      'SELECT id,name,auth_kind,revision,created_at,updated_at,encryption_context,nonce,ciphertext FROM credentials',
    )
    .all();
  old.close();
  if (!rows.length) throw Error();
  const memory = new Sqlite(':memory:');
  memory.exec(
    'PRAGMA temp_store=MEMORY; CREATE TABLE credentials(id,name,auth_kind,revision,created_at,updated_at,encryption_context,nonce,ciphertext); CREATE TABLE credential_requests(id); CREATE TABLE credential_request_delivery_attempts(id); CREATE TABLE connection_store(singleton INTEGER PRIMARY KEY,key_fingerprint TEXT)',
  );
  const add = memory.prepare('INSERT INTO credentials VALUES(?,?,?,?,?,?,?,?,?)');
  for (const row of rows) add.run(...Object.values(row));
  const tx = Object.fromEntries(
    ['get', 'run', 'all'].map((method) => [
      method,
      (sql, args = []) => memory.prepare(sql)[method](...args),
    ]),
  );
  const db = { read: (f) => f(tx), write: (f) => memory.transaction(() => f(tx))() };
  db.write((t) => connection_keys_step.apply(t));
  const vault = new Vault(db, join(root, 'planner.db'), Date.now);
  const count = (v) =>
    list_metadata(tx, rows.length, 0, v).credentials.filter(
      (item) => read_secret(tx, item, v) !== null,
    ).length;
  // Suppress expected missing-file diagnostics, including identifiers.
  console.error = () => {};
  move_old_values(db, join(root, 'absent'), { vault });
  if (
    count(vault) !== 0 ||
    tx.get('SELECT count(*) AS n FROM connection_keys_to_move').n !== rows.length
  )
    throw Error();
  move_old_values(db, join(source, 'credential-secrets/key'), { vault });
  const reopened = new Vault(db, join(root, 'planner.db'), Date.now);
  if (
    count(reopened) !== rows.length ||
    tx.get('SELECT count(*) AS n FROM connection_keys_to_move').n
  )
    throw Error();
  if (count(new Vault(db, join(root, 'without', 'planner.db'), Date.now)) !== 0) throw Error();
  memory.close();
  console.log(
    JSON.stringify({
      needed_without_old_file: rows.length,
      reopened: rows.length,
      needed_without_new_file: rows.length,
    }),
  );
} catch {
  process.exitCode = 1;
  process.stdout.write('Offline key check failed. No values reported.\n');
} finally {
  rmSync(root, { recursive: true });
}
