import type { HomeSharingPurpose, RegularStaffBridge } from "../../../desktop/src/bridge";

/* The workspace's way into sharing the home on this Mac. Setup runs the steps, at its own
   origin, so the workspace only checks whether the Mac app can, and sends the person there.
   When sharing ends, the Mac app reopens the workspace, which opens what the person was adding. */

const REOPEN_KEY = "panels:after-home-sharing";

/** Whether this is the Mac app, at bridge version 7 or later, holding a home on this Mac. */
export async function canShareHomeHere(): Promise<boolean> {
  const bridge = (globalThis as { panels?: RegularStaffBridge }).panels;
  if (typeof bridge?.openHomeSharing !== "function") return false;
  try {
    const address = await bridge.storedServerAddress();
    return address !== null && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname);
  } catch {
    return false;
  }
}

/** Whether this page can start with `purpose` open, because sharing for it sent the person away. */
export function wasSharingFor(purpose: HomeSharingPurpose): boolean {
  try { return sessionStorage.getItem(REOPEN_KEY) === purpose; } catch { return false; }
}

/** Open setup's sharing steps, and open `purpose` again once the workspace returns. False when
 *  the app refused, as it does without a recent click. */
export async function startHomeSharing(purpose: HomeSharingPurpose): Promise<boolean> {
  const bridge = (globalThis as { panels?: RegularStaffBridge }).panels;
  sessionStorage.setItem(REOPEN_KEY, purpose);
  if (await bridge?.openHomeSharing?.(purpose).catch(() => false)) return true;
  sessionStorage.removeItem(REOPEN_KEY);
  return false;
}

/** Whether sharing for `purpose` just ended with a shared home. Answers true once. After Cancel
 *  the home is still not shared, so nothing opens. */
export async function returnedFromHomeSharing(purpose: HomeSharingPurpose): Promise<boolean> {
  if (!wasSharingFor(purpose)) return false;
  const shared = !await canShareHomeHere();
  sessionStorage.removeItem(REOPEN_KEY);
  return shared;
}
