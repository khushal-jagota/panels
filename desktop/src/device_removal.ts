// Remove on the Devices list. The home refuses this installation, and the app erases itself.
import { net, session } from 'electron';
import { desktopIdentityHeaders, forgetDesktopIdentity } from './client_identity';
import { forgetLastSession } from './last_session';
import { forgetServerAddress } from './server_address';
import { savedHomeRemovedThisMac } from './removal_check';

/** Ask the saved home itself, so that a page cannot erase the app on its own word. */
export function homeRemovedThisMac(address: string): Promise<boolean> {
  return savedHomeRemovedThisMac(address, desktopIdentityHeaders(), (input, init) =>
    net.fetch(input as string, init),
  );
}

/** Forget the home's address, the screens' saved data, drafts and outbox, and this installation's id. */
export async function eraseThisMac(): Promise<void> {
  forgetServerAddress();
  forgetLastSession();
  forgetDesktopIdentity();
  await session.defaultSession.clearStorageData();
}
