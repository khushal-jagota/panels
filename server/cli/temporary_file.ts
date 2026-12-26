import { lstat, mkdtemp, open, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';

/** Opens a new file for writing, and checks that it is in the real folder. */
export async function open_new_file(path: string, real_folder: string): Promise<FileHandle> {
  const file = await open(path, 'wx', 0o600);
  try {
    const expected = join(real_folder, basename(path));
    const [opened, there, real] = await Promise.all([
      file.stat(),
      lstat(expected),
      realpath(expected),
    ]);
    if (real === expected && opened.ino === there.ino && opened.dev === there.dev) return file;
    throw new Error('Another process changed the temporary folder during the copy.');
  } catch (error) {
    await file.close();
    throw error;
  }
}
/** A file in a new folder of the temporary folder. */
export async function write_temporary_file(
  parent: string,
  prefix: string,
  name: string,
  content: string | Uint8Array,
): Promise<string> {
  const real_parent = await realpath(parent);
  const folder = await mkdtemp(join(real_parent, prefix));
  const path = join(folder, name);
  const file = await open_new_file(path, folder);
  try {
    await file.writeFile(content);
  } finally {
    await file.close();
  }
  return path;
}
