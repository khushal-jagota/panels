// Whether this installation of the app ever had a server address. The file says "never", so an app
// from before it counts as one that had an address, and so does an app that lost the file.
import { app } from 'electron';
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { INSTALLED_NAMES } from './installation_names';
import { linuxDesktop } from './this_computer/platform';
import { jsonNames, removeJson, writeJson } from './stored_json';

const FILE = INSTALLED_NAMES.app_no_address_yet_file.newest;

/** Chromium can create the Linux profile before the app writes its first record. */
export function noteFirstStart(): void {
  try {
    if (!lstatSync(app.getPath('userData'), { throwIfNoEntry: false }) || (linuxDesktop && jsonNames().length === 0)) writeJson(FILE, {});
  } catch { /* Then the home downloads after the choice. */ }
}

export function neverHadAddress(): boolean {
  return existsSync(join(app.getPath('userData'), FILE));
}

export function noteAddress(): void {
  removeJson(FILE);
}
