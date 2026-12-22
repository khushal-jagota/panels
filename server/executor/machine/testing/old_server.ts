/** The database that a server left in its folder, with only the record that names its place. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';

export function old_server_database(
  data_folder: string,
  record: { state: 'active' | 'moved'; server_id: string },
) {
  mkdirSync(data_folder, { recursive: true });
  const database = new BetterSqlite3(join(data_folder, 'planner.db'));
  database.pragma('journal_mode = WAL');
  database.exec(
    'CREATE TABLE IF NOT EXISTS server_link (singleton INTEGER PRIMARY KEY, server_id TEXT, move_number INTEGER, server_url TEXT, state TEXT)',
  );
  database
    .prepare("INSERT OR REPLACE INTO server_link VALUES (1, ?, 1, 'https://other.example', ?)")
    .run(record.server_id, record.state);
  return database;
}
