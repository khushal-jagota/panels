import { rmSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A restore leaves this file for the next start, because the home does not run during a restore. */
const RESTORED_MARK = 'restored';

export async function mark_restored(directory: string): Promise<void> {
  await chmod(directory, 0o700);
  await writeFile(join(directory, RESTORED_MARK), '');
}
/** True once after a restore. */
export function take_restored_mark(directory: string): boolean {
  try {
    rmSync(join(directory, RESTORED_MARK));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
