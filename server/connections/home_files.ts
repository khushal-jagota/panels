/** What a backup, a restore and a move of the server know about the files of Connections. */
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { connection_paths, CONNECTIONS_KEY_FILE, saved_logins_open } from './vault.ts';

export { mark_before_restore, mark_restored, restored_mark } from './restored.ts';

/** True if a restore can keep the logins of this home, because its own key opens them. */
export function live_logins_work(database_path: string): boolean {
  return saved_logins_open(connection_paths(database_path));
}
/** What the new home needs to read the saved logins and keys, by its place below the home. */
export async function secrets_for_a_new_home(
  database_path: string,
): Promise<Record<string, Buffer>> {
  const { key } = connection_paths(database_path);
  return existsSync(key) ? { [CONNECTIONS_KEY_FILE]: await readFile(key) } : {};
}
/** After a move, the new home has the logins and their key. The next action there can end these. */
export async function remove_logins_after_move(home: string): Promise<void> {
  const { directory, key } = connection_paths(join(home, 'database'));
  for (const path of [directory, directory + '.no-key', dirname(key)])
    await rm(path, { recursive: true, force: true });
}
/** The files that a full proof of a home counts, beside the logins. */
export function private_connection_files(home: string): string[] {
  return [join(home, CONNECTIONS_KEY_FILE)];
}
