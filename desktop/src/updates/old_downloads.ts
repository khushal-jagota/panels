import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const DOWNLOAD_FOLDER_PREFIX = 'desktop-update-';

/** A crash, a forced quit or a quit during a download leaves its folder. */
export async function removeOldDownloads(dataFolder: string): Promise<void> {
  const folders = (await readdir(dataFolder, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && entry.name.startsWith(DOWNLOAD_FOLDER_PREFIX))
    .map(entry => join(dataFolder, entry.name));
  // Electron treats an unpacked app.asar as a folder. The system's rm removes it as a file.
  if (folders.length > 0) await promisify(execFile)('/bin/rm', ['-rf', ...folders]);
}
