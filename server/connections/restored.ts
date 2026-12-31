import { existsSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connection_paths } from './vault.ts';

/** A restore leaves this file for the next start, because the home does not run during a restore. */
const RESTORED_MARK = 'restored';
export const restored_mark = (directory: string): string => join(directory, RESTORED_MARK);

export async function mark_restored(directory: string): Promise<void> {
  await chmod(directory, 0o700);
  await writeFile(restored_mark(directory), '');
}
/**
 * Before the database is replaced, so a stop right after that leaves the mark. A new computer has no
 * folder yet, and its database can still hold a card for an action that was done. Returns the undo.
 */
export async function mark_before_restore(directory: string): Promise<() => void> {
  const had_folder = existsSync(directory);
  if (!had_folder) await mkdir(directory, { recursive: true, mode: 0o700 });
  const had_mark = unsettled_restore(directory) !== null;
  await mark_restored(directory);
  return () => {
    if (!had_mark) restore_is_settled(directory);
    if (!had_folder) rmdirSync(directory);
  };
}
/** The time of a restore whose work is not done, in seconds. */
export function unsettled_restore(directory: string): number | null {
  const mark = statSync(restored_mark(directory), { throwIfNoEntry: false });
  return mark ? mark.mtimeMs / 1000 : null;
}
export function unsettled_restore_of_home(database_path: string): number | null {
  return unsettled_restore(connection_paths(database_path).directory);
}
export function restore_is_settled(directory: string): void {
  rmSync(restored_mark(directory), { force: true });
}
