import { app } from 'electron';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

/**
 * One app for each data folder on Linux. False: another one runs, and it was told to come to the
 * front. Chromium itself takes the lock of an app that died, also after a new computer name, so a
 * lock that is still there belongs to a running app. Without any lock the folder does not take
 * one, and the start must say so.
 */
export function claimLinuxDataFolder(): boolean {
  if (app.requestSingleInstanceLock()) return true;
  const folder = app.getPath('userData');
  if (lstatSync(join(folder, 'SingletonLock'), { throwIfNoEntry: false })) return false;
  throw new Error(`Regular Staff cannot use its data folder: ${folder}`);
}
