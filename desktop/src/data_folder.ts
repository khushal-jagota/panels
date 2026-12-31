// The app's data folder had the name Panels. The first start of this version moves its files.
import { app } from 'electron';
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { INSTALLED_NAMES } from './installation_names';
import { jsonNames } from './stored_json';

const { mac_app_data, mac_joined_machine_data_folder } = INSTALLED_NAMES;
/** In the new folder from the first moved file to the last, so a start after a power cut goes on. */
const UNFINISHED = 'moving-data-folder.json';
/** The machine code of an earlier join lives here. It runs without the app, and its own update moves it. */
const MACHINE_FOLDER = basename(mac_joined_machine_data_folder.earlier[0]!);
const isOurs = (name: string): boolean => name !== MACHINE_FOLDER && name !== '.DS_Store' && !name.startsWith('Singleton');

/** Electron can make the new folder first, because it has the product name. Only the app itself saves JSON there. */
const isUsed = (folder: string): boolean => existsSync(folder) && jsonNames(folder).length > 0;

function filesToMove(from: string, to: string): string[] {
  if (isUsed(to) && !existsSync(join(to, UNFINISHED))) return [];
  try { return readdirSync(from).filter(isOurs); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Call before anything uses the data folder. False: an app that runs still uses the earlier folder,
 * and it was told to come to the front.
 */
export function moveDataFolder(home = homedir()): boolean {
  const to = join(home, mac_app_data.newest);
  for (const earlier of mac_app_data.earlier) {
    const from = join(home, earlier);
    if (filesToMove(from, to).length > 0) {
      app.setPath('userData', from);
      if (!app.requestSingleInstanceLock()) return false;
      try {
        mkdirSync(to, { recursive: true });
        // SQLite would apply a journal that Electron left here to the database that moves in.
        if (!existsSync(join(to, UNFINISHED))) for (const name of filesToMove(from, to))
          for (const end of ['-journal', '-wal', '-shm']) rmSync(join(to, name + end), { force: true });
        writeFileSync(join(to, UNFINISHED), '{}');
        for (const name of filesToMove(from, to)) {
          rmSync(join(to, name), { recursive: true, force: true });
          renameSync(join(from, name), join(to, name));
        }
      } finally { app.releaseSingleInstanceLock(); }
    }
    rmSync(join(to, UNFINISHED), { force: true });
    try {
      if (readdirSync(from).every(name => name === '.DS_Store')) rmSync(join(from, '.DS_Store'), { force: true });
      rmdirSync(from);
    } catch { /* It is gone, or it still holds the machine code. */ }
  }
  app.setPath('userData', to);
  return true;
}
