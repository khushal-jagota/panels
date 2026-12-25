import { writeFile } from 'node:fs/promises';
import { copy_running_brain } from './brain/copy.ts';
import { MemoryFolder } from './folder.ts';

/** The one door for a backup, a restore and a move of the home. They are other processes. */
export function memory_backup(database_path: string): {
  /** The only folder of the memory that leaves the home. */
  readonly folder: string;
  refresh(): Promise<void>;
  /** After a restore of the folder, so that the next start loads it. */
  restored(): Promise<void>;
} {
  const folder = new MemoryFolder(database_path);
  return {
    folder: folder.copy,
    refresh: () => copy_running_brain(folder),
    restored: () => writeFile(folder.load_copy_mark, ''),
  };
}
