// The app had another ID before. macOS gives permissions to an ID, so this app must ask again.
// Version 0.0.11466 saved in the preferences of this app what the person had allowed. Each record
// waits for the first use, for example of the microphone, and that can be months later.
import { dialog, Notification, systemPreferences, type BrowserWindow } from 'electron';

const KEY = 'PermissionsBeforeMove';
const REASON = 'This update gave Regular Staff a new ID on this Mac, so macOS must ask you again.';

/** What the person allowed before, one time only. */
function takePermission(name: 'notifications' | 'microphone' | 'screen'): unknown {
  if (process.platform !== 'darwin') return undefined;
  const { [name]: value, ...rest } = systemPreferences.getUserDefault(KEY, 'dictionary');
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
