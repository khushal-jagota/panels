import { execFile, type ExecFileException, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { app, type BrowserWindow, dialog, net, shell } from 'electron';
import { INSTALLED_NAMES as names } from '../installation_names';
import { releaseFeed } from './feed';
import { archiveBridge, saveLinuxArchive, unpackLinuxArchive } from './linux_archive';
import { linuxOffer } from './linux_signature';
import { LinuxVersions, packaged, program, release, start } from './linux_versions';
import { DOWNLOAD_FOLDER_PREFIX } from './old_downloads';
import type { PackageUpdater } from './package';

const run = promisify(execFile);

export function linuxPackage(): PackageUpdater {
  let prompted: string | undefined;
  return {
    source() {
      let offer: Awaited<ReturnType<typeof linuxOffer>>;
      return {
        async latest(signal = AbortSignal.timeout(30_000)) {
          offer = null;
          if (!require('./linux_public_keys.json').length) return null;
          const feed = await releaseFeed('linux', signal);
          if (!feed) return null;
          const update = await linuxOffer(feed.url, app.getVersion(), release(packaged).version, (url, init) => net.fetch(String(url), init), signal, feed.version);
          if (!update || !new LinuxVersions().canOffer(update.version)) return null;
          if (update.kind === 'package') {
            if (prompted !== update.version) {
              prompted = update.version;
              void dialog.showMessageBox({
                message: 'Download Regular Staff to update this computer.',
                detail: 'The new version needs a newer installation package.',
                buttons: ['Open Download Page', 'Later'], cancelId: 1,
              }).then(({ response }) => { if (!response) return shell.openExternal('https://regularstaff.com/'); }).catch(console.warn);
            }
            return null;
          }
          offer = update;
          return { version: update.version, signedSha512: update.sha512 };
        },
        async prepare() {
          if (offer?.kind !== 'archive') throw Error('There is no verified update.');
          const { version, sha512, url } = offer;
          const folder = await mkdtemp(join(app.getPath('userData'), DOWNLOAD_FOLDER_PREFIX));
          const file = join(folder, names.linux_app_archive.newest);
          try {
            const response = await net.fetch(url.href, { signal: AbortSignal.timeout(10 * 60_000) });
            await saveLinuxArchive(response, file, sha512);
            const bridgeVersion = await archiveBridge(file, sha512, version);
            return { file, folder, version, sha512, bridgeVersion, resumesMachines: true };
          } catch (error) {
            await rm(folder, { recursive: true, force: true });
            throw error;
          }
        },
      };
    },
    async install({ file, sha512, folder, version }) {
      const versions = new LinuxVersions();
      const discard = () => run('/bin/rm', ['-rf', versions.staging]);
      await discard();
      try {
        await unpackLinuxArchive(file, sha512, versions.staging);
        versions.checkStaging(version);
        const profile = await mkdtemp(join(folder, 'trial-'));
        try {
          const result = await run(join(versions.staging, program),
            ['--update-trial', '--user-data-dir=' + profile], { timeout: 30_000 });
          if (result.stdout !== 'ready ' + version) {
            versions.reject(version);
            throw Error('The new app did not open.');
          }
        } catch (error) {
          versions.trialFailure(version, error as ExecFileException);
          throw error;
        } finally {
          await rm(profile, { recursive: true, force: true });
        }
        versions.stage(version);
      } finally {
        await discard();
      }
    },
    restart() {
      const child = spawn(start, [], { detached: true, stdio: 'ignore' });
      child.once('error', () => dialog.showErrorBox('Regular Staff', 'Close and open Regular Staff to finish the update.'));
      child.once('spawn', () => { child.unref(); app.quit(); });
    },
  };
}

function retryMark() {
  const quit = () => app.quit();
  const retry = () => {
    try { LinuxVersions.locked(versions => versions.markGood(app.getVersion())); }
    catch { return; }
    clearInterval(timer);
    app.off('will-quit', retry);
    process.off('SIGTERM', quit);
  };
  const timer = setInterval(retry, 60_000);
  timer.unref();
  app.on('will-quit', retry);
  process.on('SIGTERM', quit);
}

export async function linuxWindowShown(window: BrowserWindow) {
  try {
    if (process.argv.includes('--update-folder-error')) throw Error('Invalid saved update.');
    LinuxVersions.locked(versions => versions.shown(app.getVersion()));
  } catch {
    if (process.execPath !== join(packaged, program)) return retryMark();
    // Let the first show finish so the warning stays above the app on Wayland.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (window.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', message: 'Regular Staff could not use the saved update.',
      detail: 'Your work is safe. Remove the saved app copies to keep using the installed app and get updates again.',
      buttons: ['Remove Saved Copies', 'Later'], defaultId: 1, cancelId: 1,
    });
    if (response === 0) {
      try { LinuxVersions.reset(); }
      catch { dialog.showErrorBox('Regular Staff', 'Regular Staff could not remove the saved copies. Check the update folder permissions.'); }
    }
  }
}
