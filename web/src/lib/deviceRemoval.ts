import { writable } from "svelte/store";
import { DEVICE_REMOVED_CODE } from "../../../server/client_versions/contracts";
import { desktopBridge } from "../desktop/bridge";
import { forgetClientDeviceId } from "./clientIdentity";
import { inDesktopApp } from "./savedSession";

/** True once the home refused this browser as removed. The page shows that it was removed. */
export const browserRemoved = writable(false);
let handling = false;

/** The home's refusal of an installation that the owner removed on the Devices list. */
export async function isDeviceRemoved(response: Response): Promise<boolean> {
  if (response.status !== 410) return false;
  try {
    return ((await response.clone().json()) as { error?: { code?: unknown } })?.error?.code === DEVICE_REMOVED_CODE;
  } catch { return false; }
}

/**
 * The home answered "device removed". The Mac app asks the home again from its native side and
 * erases itself there, so a page cannot wipe the app on its own word. A browser erases its data.
 */
export function deviceRemoved(): void {
  if (handling) return;
  handling = true;
  if (inDesktopApp()) {
    // An older Mac app has no such call. It stays refused until it updates.
    void Promise.resolve().then(() => desktopBridge().checkDeviceRemoved()).catch(() => false).finally(() => { handling = false; });
    return;
  }
  browserRemoved.set(true);
  void eraseThisBrowser();
}

/** The saved copy, the outbox, drafts, the push subscription and the device id. */
async function eraseThisBrowser(): Promise<void> {
  forgetClientDeviceId();
  try { localStorage.clear(); } catch { /* storage can be disabled */ }
  try { sessionStorage.clear(); } catch { /* storage can be disabled */ }
  try {
    for (const registration of await navigator.serviceWorker?.getRegistrations() ?? []) {
      await (await registration.pushManager?.getSubscription())?.unsubscribe();
      await registration.unregister();
    }
  } catch { /* no service worker */ }
  try { for (const key of await caches.keys()) await caches.delete(key); } catch { /* no caches */ }
  try {
    for (const database of await indexedDB.databases()) if (database.name) indexedDB.deleteDatabase(database.name);
  } catch { /* no IndexedDB */ }
}
