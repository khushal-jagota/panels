import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { ClientIdentity } from './contracts.ts';

const LAST_USED_PRECISION_SECONDS = 60;
const remembered_versions = new WeakMap<
  Database,
  Map<string, { identity_json: string; last_seen_at: number }>
>();

/** The update-status read reconciles these declarations without a screen wake per request.
 * A changed declaration is saved at once. A removed installation is not recorded again.
 * The request has its answer already, so a failed save must not fail it. */
export function remember_client_version(
  database: Database,
  identity: ClientIdentity,
  now: number,
): void {
  const identity_json = JSON.stringify(identity);
  const key = `${identity.kind}\0${identity.device_id}`;
  let cache = remembered_versions.get(database);
  const cached = cache?.get(key);
  if (
    cached !== undefined &&
    cached.identity_json === identity_json &&
    Math.abs(now - cached.last_seen_at) < LAST_USED_PRECISION_SECONDS
  )
    return;
  try {
    const saved = database.read((sql) =>
      sql.get<{ identity_json: string; last_seen_at: number }>(
        'SELECT identity_json,last_seen_at FROM client_versions WHERE kind=? AND device_id=?',
        [identity.kind, identity.device_id],
      ),
    );
    if (
      saved?.identity_json === identity_json &&
      Math.abs(now - saved.last_seen_at) < LAST_USED_PRECISION_SECONDS
    ) {
      if (!cache) {
        cache = new Map();
        remembered_versions.set(database, cache);
      }
      cache.set(key, { identity_json, last_seen_at: saved.last_seen_at });
      return;
    }
    database.write(
      (tx) => {
        tx.run(
          `INSERT INTO client_versions(kind,device_id,identity_json,first_seen_at,last_seen_at) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,device_id) DO UPDATE SET identity_json=excluded.identity_json,last_seen_at=excluded.last_seen_at
        WHERE removed_at IS NULL`,
          [identity.kind, identity.device_id, identity_json, now, now],
        );
      },
      { changeSignal: 'silent' },
    );
    if (!cache) {
      cache = new Map();
      remembered_versions.set(database, cache);
    }
    cache.set(key, { identity_json, last_seen_at: now });
  } catch (error) {
    console.error('Could not save when a device was last used.', error);
  }
}

/** Retain the last declaration from every device, including one that is away. */
export function list_client_versions(sql: ReadSql): ClientIdentity[] {
  return sql
    .all<{ identity_json: string }>(
      'SELECT identity_json FROM client_versions WHERE removed_at IS NULL ORDER BY kind,device_id',
    )
    .map((row) => JSON.parse(row.identity_json) as ClientIdentity);
}

/** The owner removed this installation from the Devices list. */
export function client_removed(sql: ReadSql, identity: ClientIdentity): boolean {
  return !!sql.get(
    'SELECT 1 FROM client_versions WHERE kind=? AND device_id=? AND removed_at IS NOT NULL',
    [identity.kind, identity.device_id],
  );
}
