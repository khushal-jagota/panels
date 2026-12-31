import { randomUUID } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';

export interface SourceRow {
  /** The name at the service when the person made these choices. */
  person: string | null;
  /** Slack channel IDs or Google calendar IDs. An empty Google list means all. */
  channels: readonly string[];
  last_read: unknown;
}
export function read_source(sql: ReadSql, account_id: string): SourceRow {
  const row = sql.get<{ person: string | null; channels: string; last_read: string | null }>(
    'SELECT person,channels,last_read FROM memory_source_accounts WHERE account_id=?',
    [account_id],
  );
  if (!row) return { person: null, channels: [], last_read: null };
  const { person, channels, last_read } = row;
  return {
    person,
    channels: JSON.parse(channels) as string[],
    last_read: last_read === null ? null : JSON.parse(last_read),
  };
}
export function save_source(tx: TransactionSql, account_id: string, row: SourceRow): void {
  tx.run(
    `INSERT INTO memory_source_accounts(account_id,person,channels,last_read) VALUES(?,?,?,?)
    ON CONFLICT(account_id) DO UPDATE SET
      person=excluded.person,channels=excluded.channels,last_read=excluded.last_read`,
    [
      account_id,
      row.person,
      JSON.stringify(row.channels),
      row.last_read === null ? null : JSON.stringify(row.last_read),
    ],
  );
}
export function list_links(sql: ReadSql): Array<{ link_id: string; url: string }> {
  return sql.all('SELECT link_id,url FROM memory_source_links ORDER BY added_at,rowid');
}
export function add_link(tx: TransactionSql, url: string, now: number): void {
  tx.run(
    'INSERT INTO memory_source_links(link_id,url,added_at) VALUES(?,?,?) ON CONFLICT(url) DO NOTHING',
    [randomUUID(), url, now],
  );
}
export function remove_link(tx: TransactionSql, link_id: string): void {
  tx.run('DELETE FROM memory_source_links WHERE link_id=?', [link_id]);
}
