import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

/** OpenCode 2 keeps its logins in the table `credential` of this database. */
const database_path = (environment: Readonly<NodeJS.ProcessEnv>) =>
  join(
    environment.XDG_DATA_HOME || join(environment.HOME!, '.local/share'),
    'opencode/opencode.db',
  );

function read_database<T>(path: string, read: (database: DatabaseSync) => T): T | null {
  if (!existsSync(path)) return null;
  const uri = pathToFileURL(path);
  // Without a WAL, an ordinary read creates files beside the database. With one, only an ordinary read sees it.
  if (!existsSync(`${path}-wal`)) uri.searchParams.set('immutable', '1');
  const database = new DatabaseSync(uri.href, { readOnly: true });
  try {
    const has_logins = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential'")
      .get();
    return has_logins ? read(database) : null;
  } finally {
    database.close();
  }
}

/** The IDs of the OpenAI logins, the only ones that Regular Staff signs in. */
export function saved_openai_logins(environment: Readonly<NodeJS.ProcessEnv>): readonly string[] {
  return (
    read_database(database_path(environment), (database) =>
      database
        .prepare("SELECT id FROM credential WHERE integration_id = 'openai'")
        .all()
        .map(({ id }) => String(id)),
    ) ?? []
  );
}

// A renewal ends the old token at the provider, so a renewal in the copy would sign the person out.
function without_renewal(value: string): string {
  const login = JSON.parse(value);
  return login.type === 'oauth'
    ? JSON.stringify({ ...login, refresh: '', expires: Date.UTC(2100, 0) })
    : value;
}

/** Writes a database with the logins and no sessions. False: OpenCode 2 has no login here. */
export function copy_logins(environment: Readonly<NodeJS.ProcessEnv>, target: string): boolean {
  const source = read_database(database_path(environment), (database) => ({
    tables: database
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all(),
    // OpenCode repeats each schema change that `migration` does not name.
    migration: database.prepare('SELECT * FROM migration').all(),
    credential: database
      .prepare('SELECT * FROM credential')
      .all()
      .map((row) => ({ ...row, value: without_renewal(String(row.value)) })),
  }));
  if (!source?.credential.length) return false;
  const copy = new DatabaseSync(target);
  try {
    for (const { sql } of source.tables) copy.exec(String(sql));
    for (const table of ['migration', 'credential'] as const)
      for (const row of source[table]) {
        const columns = Object.keys(row);
        copy
          .prepare(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => '?')})`)
          .run(...Object.values(row));
      }
  } finally {
    copy.close();
  }
  return true;
}
