import { writeFile } from 'node:fs/promises';
import { copy_running_brain, with_copy_lock } from './brain/copy.ts';
import { MemoryFolder } from './folder.ts';

/** The one door for a backup, a restore and a move of the home. They are other processes. */
export function memory_backup(database_path: string): {
  /** The only folder of the memory that leaves the home. */
  readonly folder: string;
  /** Without a new copy it throws, and the older one stays. */
  refresh(): Promise<void>;
  /** No new copy takes the place of the folder during this work. */
  read<Result>(work: () => Promise<Result>): Promise<Result>;
  /** After a person restored the folder, so that the next start loads it. */
  restored(): Promise<void>;
} {
  const folder = new MemoryFolder(database_path);
  return {
    folder: folder.copy,
    refresh: () => copy_running_brain(folder),
    read: (work) => with_copy_lock(folder, work),
    restored: () => writeFile(folder.load_copy_mark, ''),
  };
}
