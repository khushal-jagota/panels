import { app } from 'electron';
import { mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DOWNLOAD_FOLDER_PREFIX } from './old_downloads';
import type { PackageUpdater } from './package';

/**
 * This app runs from inside the package under the old ID. The update that it needs is on this Mac:
 * the program of that package puts this app in its place. No newer release installs before that,
 * because a change inside the package breaks its signature.
 */
export function enclosedPackage(): PackageUpdater {
  return {
    needs: 'This update needs an administrator password for this Mac. macOS asks for it when the app restarts.',
    source: () => ({
      latest: async () => ({ version: app.getVersion() }),
      prepare: async () => ({
        file: '', folder: await mkdtemp(join(app.getPath('userData'), DOWNLOAD_FOLDER_PREFIX)),
        version: app.getVersion(), sha512: '', resumesMachines: true,
        // A server that needs a newer app must not refuse this step, because the newer app comes after it.
        bridgeVersion: Number.MAX_SAFE_INTEGER,
      }),
    }),
    install: async () => { /* The program of the package does it after this app has closed. */ },
    restart: () => {
      // Only an app that macOS opens itself gets the keyboard for its password question.
      app.relaunch({ execPath: '/usr/bin/open', args: [resolve(process.execPath, '../../../../../..'), '--args', '--ask-again'] });
      app.quit();
    },
  };
}
