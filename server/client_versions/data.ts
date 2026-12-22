import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { ClientIdentity } from './contracts.ts';

/** The update-status read reconciles these declarations without a screen wake per request.
 * A removed installation is not recorded again. */
export function remember_client_version(
  database: Database,
  identity: ClientIdentity,
  now: number,
): void {
  database.write(
    (tx) => {
      tx.run(
        `INSERT INTO client_versions(kind,device_id,identity_json,first_seen_at,last_seen_at) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,device_id) DO UPDATE SET identity_json=excluded.identity_json,last_seen_at=excluded.last_seen_at
        WHERE removed_at IS NULL`,
        [identity.kind, identity.device_id, JSON.stringify(identity), now, now],
      );
    },
    { changeSignal: 'silent' },
  );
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
