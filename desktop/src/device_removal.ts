// Remove on the Devices list. The home refuses this installation, and the app erases itself.
import { net, session } from 'electron';
import { desktopIdentityHeaders, forgetDesktopIdentity } from './client_identity';
import { forgetConnectionLog } from './connection_log';
import { forgetHomeSharing } from './home_sharing_mac';
import { forgetLastSession } from './last_session';
import { forgetNotifications } from './notifications';
import { forgetServerAddress, serverAddress } from './server_address';
import { changingServer } from './server_change';
import { savedHomeRemovedThisMac } from './removal_check';

/** Ask the saved home itself, so that a page cannot erase the app on its own word. */
export function homeRemovedThisMac(address: string): Promise<boolean> {
  return savedHomeRemovedThisMac(
    address,
    desktopIdentityHeaders(),
    (input, init) => net.fetch(input as string, init),
    () => !changingServer() && serverAddress() === address,
  );
}

/**
 * Forget the home's address, this installation's id, and then all that the app keeps for the
 * home: the opened files, the screens' saved data, drafts and outbox, the last screen and the
 * connection log.
 * The screens close before their storage is cleared, because an open page can write its data back.
 * The last session goes first too, so after a quit part way the next connection clears the rest.
 */
export async function eraseThisMac(leaveScreens: () => Promise<void>): Promise<void> {
  forgetServerAddress();
  forgetLastSession();
  forgetHomeSharing();
  forgetDesktopIdentity();
  await leaveScreens();
  forgetLastSession();
  forgetConnectionLog();
  forgetNotifications();
  await session.defaultSession.clearCache();
  await session.defaultSession.clearStorageData();
}
