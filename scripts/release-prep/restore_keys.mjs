// Test manual restore on a fresh machine, with and without the old file, using fictional rows.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { createDatabase, createDatabaseFromSeed } from '../../server/core/database/index.ts';
import { application_schema_seed } from '../../server/core/database/admission.ts';
import { create_database_backup } from '../../server/environments/backup/capture.ts';
import { restore_database_snapshot } from '../../server/environments/backup/restore.ts';
import { SavedKeys } from '../../server/connections/keys/index.ts';

const oracle = JSON.parse(
  readFileSync(
    new URL('../../server/connections/keys/fixtures/python-cipher.json', import.meta.url),
  ),
);
const root = mkdtempSync(join(tmpdir(), 'restore-check-'));
const backup_dir = join(root, 'backups');
const db_path = join(root, 'planner.db');
const rows = Array.from({ length: 9 }, (_, i) => oracle.credentials[i % oracle.credentials.length]);
try {
  createDatabaseFromSeed(db_path, application_schema_seed, (tx) => {
    rows.forEach((row, i) => {
      const id = 'old_' + i;
      tx.run('INSERT INTO connection_keys VALUES(?,?,?,NULL,7,1,2)', [
        id,
        id,
        row.metadata.auth_kind,
      ]);
      tx.run('INSERT INTO connection_keys_to_move VALUES(?,?,?,?)', [
        id,
        ...[row.associated_data_hex, row.nonce_hex, row.ciphertext_hex].map((hex) =>
          Buffer.from(hex, 'hex'),
        ),
      ]);
    });
  }).close();
  mkdirSync(join(root, 'credential-secrets'), { mode: 0o700 });
  const old = Buffer.from(oracle.key_hex, 'hex');
  writeFileSync(join(root, 'credential-secrets/key'), old, { mode: 0o600 });
  const snapshot = await create_database_backup(db_path, backup_dir, 'a'.repeat(40));
  for (const supplied of [false, true]) {
    const dir = join(root, String(supplied));
    const dest = join(dir, 'planner.db');
    mkdirSync(join(dir, 'credential-secrets'), { recursive: true, mode: 0o700 });
    const old_credential_key_path = join(dir, 'credential-secrets/key');
    if (supplied) writeFileSync(old_credential_key_path, old, { mode: 0o600 });
    await restore_database_snapshot(snapshot, dest, { live_stopped: true });
    const db = createDatabase(dest);
    try {
      const keys = new SavedKeys(
        db,
        { db_path: dest, old_credential_key_path, backup_dir },
        Date.now,
      );
      const error = console.error;
      try {
        console.error = () => {};
        keys.move_old_values();
      } finally {
        console.error = error;
      }
      const matches = rows.filter((row, i) =>
        isDeepStrictEqual(keys.get('old_' + i), supplied ? row.secret : null),
      ).length;
      if (matches !== rows.length) throw Error('Restored values did not match');
      console.log(supplied ? 'Opened' : 'Needed again', matches);
    } finally {
      db.close();
    }
  }
} finally {
  rmSync(root, { recursive: true });
}
