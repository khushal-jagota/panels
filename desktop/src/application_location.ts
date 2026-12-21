import { app, dialog } from 'electron';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// ShipIt relaunches at the old path. Electron then waits for this process to
// exit before the move, so the Dock cannot drop the pin of a running app.
function renameInstalledApp(): boolean {
  const bundle = resolve(process.execPath, '../../..');
  // Only migrate known install names. Leave a user's custom filename alone.
  if (!['Panels.app', 'Personnel.app'].includes(basename(bundle))) return true;
  const destination = join(dirname(bundle), app.name + '.app');
  if (destination === bundle || existsSync(destination)) return true;

  if (process.argv.includes('--keep-install-name')) return true;
  app.relaunch({ execPath: join(bundle, 'Contents/Helpers/rename-app'), args: [] });
  app.exit(0);
  return false;
}

/** False means Electron will quit this copy and relaunch the app from Applications. */
export async function prepareApplicationLocation(): Promise<boolean> {
  if (process.platform !== 'darwin' || !app.isPackaged) return true;
  if (app.isInApplicationsFolder()) return renameInstalledApp();

  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Move Regular Staff to Applications?',
    detail: 'Install Regular Staff in Applications for normal Mac app updates.',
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
      message: 'Regular Staff could not move to Applications.',
      detail: `${error instanceof Error ? error.message : String(error)}\n\nYou can quit Regular Staff and drag it into Applications from the disk image.`,
      buttons: ['Continue'],
    });
    return true;
  }
}
