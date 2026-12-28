/** Which saved key starts the cloud tasks of a Project. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';

export const start_key_of = (sql: ReadSql, project_id: string): string | null =>
  sql.get<{ key_id: string }>('SELECT key_id FROM cloud_start_keys WHERE project_id=?', [
    project_id,
  ])?.key_id ?? null;

/** Null: an agent asked for this key, and not the start of a cloud task. */
export const project_of_key_request = (sql: ReadSql, request_id: string): string | null =>
  sql.get<{ project_id: string }>(
    'SELECT project_id FROM cloud_start_key_requests WHERE request_id=?',
    [request_id],
  )?.project_id ?? null;

export function mark_key_request(tx: TransactionSql, request_id: string, project_id: string): void {
  tx.run('INSERT INTO cloud_start_key_requests(request_id,project_id) VALUES(?,?)', [
    request_id,
    project_id,
  ]);
}
export function keep_start_key(tx: TransactionSql, project_id: string, key_id: string): void {
  tx.run(
    'INSERT INTO cloud_start_keys(project_id,key_id) VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET key_id=excluded.key_id',
    [project_id, key_id],
  );
}
/** The card of this chat that still waits for the key of this Project. */
export const waiting_key_request = (
  sql: ReadSql,
  conversation_id: string,
  project_id: string,
): string | null =>
  sql.get<{ request_id: string }>(
    `SELECT r.request_id FROM connection_key_requests r JOIN cloud_start_key_requests s USING(request_id)
      WHERE r.conversation_id=? AND s.project_id=? AND json_extract(r.body,'$.state')='pending'
      ORDER BY r.rowid DESC LIMIT 1`,
    [conversation_id, project_id],
  )?.request_id ?? null;
