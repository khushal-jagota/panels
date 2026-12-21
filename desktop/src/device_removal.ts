// Remove on the Devices list. The home refuses this installation, and the app erases itself.
import { net, session } from 'electron';
import { desktopIdentityHeaders, forgetDesktopIdentity } from './client_identity';
import { forgetLastSession } from './last_session';
import { forgetServerAddress } from './server_address';

/** The code in server/client_versions/contracts.ts. */
const DEVICE_REMOVED_CODE = 'device_removed';

/** Ask the home itself, so that a page cannot erase the app on its own word. */
export async function homeRemovedThisMac(address: string): Promise<boolean> {
  try {
    const response = await net.fetch(`${address}/api/meta`, {
      headers: desktopIdentityHeaders(),
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 410) return false;
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    return body?.error?.code === DEVICE_REMOVED_CODE;
  } catch {
    return false;
  }
}

/** Forget the home's address, the screens' saved data, drafts and outbox, and this installation's id. */
export async function eraseThisMac(): Promise<void> {
  forgetServerAddress();
  forgetLastSession();
  forgetDesktopIdentity();
  await session.defaultSession.clearStorageData();
}
