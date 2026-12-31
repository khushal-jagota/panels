import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { OPENCODE_SETTINGS } from '../../agent_access/program_settings.ts';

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

/** Keep quoted strings intact in both passes. A comment can follow a trailing comma. */
function read_settings(file: string) {
  try {
    const text = readFileSync(file, 'utf8')
      .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, '$1 ')
      .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, '$1');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The free models are available even without a login for their service. */
export function allow_default(model: string, env: Readonly<NodeJS.ProcessEnv>): boolean {
  const provider = model.split('/')[0];
  if (provider !== 'opencode' && provider !== 'opencode-go') return true;
  try {
    const path = database_path(env);
    const saved = read_database(path, (db) =>
      Boolean(
        db.prepare('SELECT 1 FROM credential WHERE integration_id = ? LIMIT 1').get(provider),
      ),
    );
    if (saved) return true;
    // Once migrated, an old file cannot undo a later sign-out.
    const legacy = join(path, '..', 'auth.json');
    if (
      saved === null &&
      existsSync(legacy) &&
      Object.hasOwn(JSON.parse(readFileSync(legacy, 'utf8')), provider)
    )
      return true;
    const files = (folder?: string) =>
      folder ? OPENCODE_SETTINGS.map((name) => join(folder, name)) : [];
    const config = join(env.XDG_CONFIG_HOME || join(env.HOME!, '.config'), 'opencode');
    let chosen: string | undefined;
    let has_key = false;
    // OpenCode 2.6.7 merges the account settings in this order, one field at a time.
    for (const file of [
      ...files(config),
      ...files(env.OPENCODE_CONFIG_DIR),
      env.OPENCODE_CONFIG,
      ...files(join(env.HOME!, '.opencode')),
    ]) {
      if (!file) continue;
      const settings = read_settings(file);
      if (!settings) continue;
      if (typeof settings.model === 'string') chosen = settings.model;
      // The service uses "public" for anonymous access.
      const configured =
        settings.providers?.[provider]?.settings?.apiKey ??
        settings.provider?.[provider]?.options?.apiKey;
      if (typeof configured === 'string') has_key = !!configured.trim() && configured !== 'public';
    }
    return has_key || chosen === model;
  } catch {
    // An unreadable login cannot authorize an automatic choice.
    return false;
  }
}
