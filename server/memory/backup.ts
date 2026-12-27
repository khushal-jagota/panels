import { writeFile } from 'node:fs/promises';
import { copy_running_brain, with_copy_lock } from './brain/copy.ts';
import { gbrain_version_of_app, get_programs_of_update } from './brain/programs.ts';
import { MemoryFolder } from './folder.ts';
import { self_improving_staff_is_shown } from './shown.ts';

/** The one door for a backup, a restore and a move of the home. They are other processes. */
export function memory_backup(database_path: string): {
  /** The only folder of the memory that leaves the home. */
  readonly folder: string;
  /** Without a new copy it throws, and the older one stays. */
  refresh(): Promise<void>;
  /** No new copy takes the place of the folder during this work. */
  read<Result>(work: () => Promise<Result>): Promise<Result>;
  /** What the first start of the app in this folder copies, before a new GBrain changes anything. */
  copied_by_update(app: string): readonly string[];
  /** Gets the programs that the app in this folder needs, while the old app still runs. */
  get_programs_of_update(app: string, signal: AbortSignal): Promise<void>;
  /** After a person restored the folder, so that the next start loads it. */
  restored(): Promise<void>;
} {
  const folder = new MemoryFolder(database_path);
  return {
    folder: folder.copy,
    refresh: () => copy_running_brain(folder),
    read: (work) => with_copy_lock(folder, work),
    copied_by_update: (app) => {
      const present = folder.read_state()?.gbrain_version ?? null;
      const next = gbrain_version_of_app(app);
      // The last backup shows the size of the database and the pages.
      return present === null || next === null || present === next
        ? []
        : [folder.copy, folder.clones];
    },
    get_programs_of_update: async (app, signal) => {
      if (self_improving_staff_is_shown() && folder.read_choices()?.enabled)
        await get_programs_of_update(folder, app, signal);
    },
    restored: () => writeFile(folder.load_copy_mark, ''),
  };
}
