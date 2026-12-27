import { dirname, join } from 'node:path';
import { SavedKeys } from '../connections/keys/index.ts';
import type { Database } from '../core/database/contracts.ts';

/** The saved keys of a home that never had the old key store. */
export function saved_keys_at(database: Database, db_path: string, now = 1): SavedKeys {
  const root = dirname(db_path);
  return new SavedKeys(
    database,
    {
      db_path,
      old_credential_key_path: join(root, 'credential-secrets/key'),
      backup_dir: join(root, 'backups'),
    },
    () => now,
  );
}
