import { writable } from "svelte/store";
import { DEVICE_REMOVED_CODE } from "../../../server/client_versions/contracts";
import { desktopBridge } from "../desktop/bridge";
import { clientIdentityHeaders, forgetClientDeviceId } from "./clientIdentity";
import { inDesktopApp, stopSavingSession } from "./savedSession";

/** True once the home refused this browser as removed. The page shows that it was removed. */
export const browserRemoved = writable(false);
let handling = false;
let removedHere = false;

/** After the erase this page sends nothing more to the home until Start again reloads it. A
 *  request would carry a new device id and add this browser to the Devices list again. */
export function isRemovedHere(): boolean { return removedHere; }

/** The answer that stands in for any request after the erase. */
export function removedAnswer(): Response {
  return new Response(JSON.stringify({ error: { code: DEVICE_REMOVED_CODE, message: "This browser was removed from your Regular Staff.", detail: {} } }), { status: 410, headers: { "content-type": "application/json" } });
}

/** The home's refusal of an installation that the owner removed on the Devices list. Only this
 *  page's own home can remove it: an answer from another address, also after a redirect, cannot. */
export async function isDeviceRemoved(response: Response): Promise<boolean> {
  if (response.status !== 410) return false;
  try {
    if (response.url && new URL(response.url).origin !== location.origin) return false;
  } catch { return false; }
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
  removedHere = true;
  stopSavingSession();
  browserRemoved.set(true);
  void eraseThisBrowser();
}

/** The browser's copies of files, the saved copy, the outbox, drafts, the push subscription and the
 *  device id. */
async function eraseThisBrowser(): Promise<void> {
  // Only an HTTP answer to the removed id can tell the browser to drop its copies of files, and
  // Remove mostly arrives over the live connection. The rest does not wait for that answer.
  void fetch("/api/meta", { headers: clientIdentityHeaders(), cache: "no-store" }).catch(() => {});
  forgetClientDeviceId();
  void navigator.clearAppBadge?.().catch(() => {});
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
