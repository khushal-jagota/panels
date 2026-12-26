import { app } from 'electron';
import { readlinkSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

/** Chromium keeps the lock in the data folder as a link to `<computer>-<process>`. */
function lockHolder(): string | null {
  try { return readlinkSync(join(app.getPath('userData'), 'SingletonLock')); } catch { return null; }
}

/**
 * One app for each data folder on Linux. False: another one runs, and it was told to come to the
 * front. Chromium replaces the lock of an app that died, except when the computer got a new name
 * since. Without any lock the folder does not take one, and the start must say so.
 */
export function claimLinuxDataFolder(): boolean {
  if (app.requestSingleInstanceLock()) return true;
  const holder = lockHolder();
  if (holder?.replace(/-\d+$/, '') === hostname()) return false;
  if (holder) {
    rmSync(join(app.getPath('userData'), 'SingletonLock'), { force: true });
    if (app.requestSingleInstanceLock()) return true;
  }
  throw new Error(`Regular Staff cannot use its data folder: ${app.getPath('userData')}`);
}
