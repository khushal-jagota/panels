import { rmSync, statSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A restore leaves this file for the next start, because the home does not run during a restore. */
const RESTORED_MARK = 'restored';

export async function mark_restored(directory: string): Promise<void> {
  await chmod(directory, 0o700);
  await writeFile(join(directory, RESTORED_MARK), '');
}
/** The time of a restore whose work is not done, in seconds. */
export function unsettled_restore(directory: string): number | null {
  const mark = statSync(join(directory, RESTORED_MARK), { throwIfNoEntry: false });
  return mark ? mark.mtimeMs / 1000 : null;
}
export function restore_is_settled(directory: string): void {
  rmSync(join(directory, RESTORED_MARK), { force: true });
}
