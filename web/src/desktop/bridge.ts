import type { RegularStaffBridge } from "../../../desktop/src/bridge";

/** What the Mac app gives its pages, or undefined in a browser. */
export const appBridge = (): RegularStaffBridge | undefined =>
  (globalThis as { regularStaff?: RegularStaffBridge }).regularStaff;

export const desktopBridge = (): RegularStaffBridge => appBridge()!;
