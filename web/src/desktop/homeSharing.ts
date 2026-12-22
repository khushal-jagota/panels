import type { HomeSharingPurpose, PanelsBridge } from "../../../desktop/src/bridge";

/* The workspace's way into sharing the home on this Mac. Setup runs the steps, at its own
   origin, so the workspace only checks whether the Mac app can, and sends the person there.
   When sharing ends, the Mac app reopens the workspace, which opens what the person was adding. */

const REOPEN_KEY = "panels:after-home-sharing";

/** Whether this is the Mac app, at bridge version 7 or later, holding a home on this Mac. */
export async function canShareHomeHere(): Promise<boolean> {
  const bridge = (globalThis as { panels?: PanelsBridge }).panels;
  if (typeof bridge?.openHomeSharing !== "function") return false;
  try {
    const address = await bridge.storedServerAddress();
    return address !== null && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname);
  } catch {
    return false;
  }
}

/** Open setup's sharing steps, and open `purpose` again once the workspace returns. */
export async function startHomeSharing(purpose: HomeSharingPurpose): Promise<void> {
  const bridge = (globalThis as { panels?: PanelsBridge }).panels;
  sessionStorage.setItem(REOPEN_KEY, purpose);
  if (!await bridge?.openHomeSharing?.(purpose).catch(() => false)) sessionStorage.removeItem(REOPEN_KEY);
}

/** Whether sharing for `purpose` just ended with a shared home. After Cancel the home is still
 *  not shared, so nothing opens. */
export async function homeSharedFor(purpose: HomeSharingPurpose): Promise<boolean> {
  if (sessionStorage.getItem(REOPEN_KEY) !== purpose) return false;
  if (!await canShareHomeHere()) return true;
  sessionStorage.removeItem(REOPEN_KEY);
  return false;
}

/** The same question from the part that opens `purpose` again. Answers true once. */
export async function returnedFromHomeSharing(purpose: HomeSharingPurpose): Promise<boolean> {
  if (!await homeSharedFor(purpose)) return false;
  sessionStorage.removeItem(REOPEN_KEY);
  return true;
}
