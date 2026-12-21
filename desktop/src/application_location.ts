import { app, dialog } from 'electron';
import { execFileSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// ShipIt must finish its relaunch at the old path. Move only the outer directory
// after that relaunch, before the app opens its first window or starts an update.
function renameInstalledApp(): boolean {
  const bundle = resolve(process.execPath, '../../..');
  if (basename(bundle) !== 'Panels.app') return true;
  const destination = join(dirname(bundle), 'Personnel.app');
  if (existsSync(destination)) return true;

  try {
    renameSync(bundle, destination);
  } catch (error) {
    console.warn('Could not rename the installed app', error);
    return true;
  }

  app.releaseSingleInstanceLock();
  try {
    execFileSync('/usr/bin/open', ['-n', destination]);
  } catch (error) {
    // Restore the paths that this process uses for its helpers and resources.
    renameSync(destination, bundle);
    console.warn('Could not reopen Personnel', error);
    return app.requestSingleInstanceLock();
  }
  app.exit(0);
  return false;
}

/** False means Electron will quit this copy and relaunch the app from Applications. */
export async function prepareApplicationLocation(): Promise<boolean> {
  if (process.platform !== 'darwin' || !app.isPackaged) return true;
  if (app.isInApplicationsFolder()) return renameInstalledApp();

  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Move Personnel to Applications?',
    detail: 'Install Personnel in Applications for normal Mac app updates.',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return true;

  try {
    // Electron copies, quits, and relaunches on success. A canceled authorization returns false.
    return !app.moveToApplicationsFolder();
  } catch (error) {
    await dialog.showMessageBox({
      type: 'error',
      message: 'Personnel could not move to Applications.',
      detail: `${error instanceof Error ? error.message : String(error)}\n\nYou can quit Personnel and drag it into Applications from the disk image.`,
      buttons: ['Continue'],
    });
    return true;
  }
}
