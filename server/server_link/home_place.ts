/** The part of a database that says where the home is. A restore keeps it, because machines refuse an older move number. */
import {
  checkpointDatabase,
  createDatabase,
  createReadAccess,
  readStoppedDatabaseFile,
} from '../core/database/index.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import type { ServerLocation } from './contracts.ts';
import { read_server_location } from './data.ts';

type Row = Record<string, string | number | null>;
export interface HomePlace {
  readonly location: ServerLocation;
  readonly machine: Row;
  readonly credential: Row | undefined;
}

function read_location(sql: ReadSql): ServerLocation {
  const location = read_server_location(sql);
  if (location === null) throw new Error('The database has no server identity.');
  return location;
}

export async function read_home_place(database_path: string): Promise<HomePlace> {
  // The restore moves the WAL away before it replaces the database. The checkpoint makes sure that
  // a restore that stops between these two steps finds the place again.
  return readStoppedDatabaseFile(database_path, async () => {
    const reader = createReadAccess(database_path);
    try {
      return reader.read((sql) => {
        const home = home_machine_id(sql);
        return {
          location: read_location(sql),
          machine: sql.get<Row>('SELECT * FROM machines WHERE machine_id=?', [home])!,
          credential: sql.get<Row>(
            'SELECT * FROM machine_executor_credentials WHERE machine_id=?',
            [home],
          ),
        };
      });
    } finally {
      reader.close();
    }
  });
}

/** A backup can have an older schema, so only the columns that it has are written. */
function put_machine_row(
  tx: TransactionSql,
  table: 'machines' | 'machine_executor_credentials',
  row: Row,
): void {
  const columns = tx
    .all<{ name: string }>('SELECT name FROM pragma_table_info(?)', [table])
    .map(({ name }) => name)
    .filter((name) => Object.hasOwn(row, name));
  tx.run(
    `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})
     ON CONFLICT(machine_id) DO UPDATE SET ${columns.map((name) => `${name}=excluded.${name}`).join(',')}`,
    columns.map((name) => row[name]!),
  );
}

export function put_home_place(database_path: string, place: HomePlace): void {
  const { location, machine, credential } = place;
  const database = createDatabase(database_path);
  try {
    database.write((tx) => {
      const restored = read_location(tx);
      if (restored.server_id !== location.server_id) return;
      // An earlier restore can have taken this home back to an old number. This backup repairs it.
      if (location.state === 'active' && restored.move_number > location.move_number) return;
      tx.run('UPDATE server_link SET move_number=?,server_url=?,state=? WHERE singleton=1', [
        location.move_number,
        location.server_url,
        location.state,
      ]);
      tx.run('UPDATE machines SET is_home=0');
      put_machine_row(tx, 'machines', machine);
      if (credential) put_machine_row(tx, 'machine_executor_credentials', credential);
    });
    // Only the main file of the copy replaces the database.
    checkpointDatabase(database, 'TRUNCATE');
  } finally {
    database.close();
  }
}
