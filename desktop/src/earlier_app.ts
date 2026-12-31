// The app had another ID before. macOS gives permissions to an ID, so this app must ask again.
// `desktop/mac/old_app.m` reads what the person allowed and saves it in the preferences of this app.
import { dialog, Notification, systemPreferences, type BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { INSTALLED_NAMES } from './installation_names';

const KEY = 'PermissionsBeforeMove';
const REASON = 'This update gave Regular Staff a new ID on this Mac, so macOS must ask you again.';
const bundle = resolve(process.execPath, '../../..');

/** This app runs from inside the package under the old ID, because it could not take its place. */
export const insideEarlierApp = bundle.includes('.app/Contents/Helpers/');

/** What the person allowed before, one time only. */
function takePermission(name: 'notifications' | 'microphone' | 'screen'): unknown {
  if (process.platform !== 'darwin') return undefined;
  const { [name]: value, ...rest } = systemPreferences.getUserDefault(KEY, 'dictionary');
  // Keep the empty record. The old package writes a new one only if there is none.
  if (value) systemPreferences.setUserDefault(KEY, 'dictionary', rest);
  return value;
}

export async function askForNotificationsAgain(window: BrowserWindow): Promise<void> {
  const before = takePermission('notifications');
  if (!before) return;
  await dialog.showMessageBox(window, {
    message: 'Allow notifications again',
    detail: REASON + (before === 'changed' ? '\n\nYou had changed how they look or sound. Set that again in System Settings → Notifications.' : ''),
    buttons: ['Continue'],
  });
  // Electron asks macOS when it first prepares notifications.
  Notification.isSupported();
}

export async function explainMicrophone(window: BrowserWindow): Promise<void> {
  if (!takePermission('microphone') || systemPreferences.getMediaAccessStatus('microphone') !== 'not-determined') return;
  await dialog.showMessageBox(window, { message: 'Allow the microphone again', detail: REASON, buttons: ['Continue'] });
}

/** The line for the message about Screen Recording. */
export const screenRecordingReason = (): string | undefined => takePermission('screen') ? REASON : undefined;

/** A power cut leaves the old package hidden beside the app. The caches of the old ID have no reader. */
export async function removeEarlierApp(): Promise<void> {
  if (insideEarlierApp) return;
  await rm(join(dirname(bundle), `.${basename(bundle, '.app')}.moving.app`), { recursive: true, force: true });
  for (const id of INSTALLED_NAMES.mac_app_identifier.earlier) {
    await promisify(execFile)('/usr/bin/defaults', ['delete', id]).catch(() => { /* It has none. */ });
    for (const path of [`Preferences/${id}.plist`, `Caches/${id}`, `Caches/${id}.ShipIt`, `HTTPStorages/${id}`,
      `Saved Application State/${id}.savedState`])
      await rm(join(homedir(), 'Library', path), { recursive: true, force: true });
  }
}
