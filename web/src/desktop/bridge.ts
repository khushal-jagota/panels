import type { RegularStaffBridge } from "../../../desktop/src/bridge";

/** What the Mac app gives its pages, or undefined in a browser. Earlier apps give it only as `panels`. */
export function appBridge(): RegularStaffBridge | undefined {
  const page = globalThis as { regularStaff?: RegularStaffBridge; panels?: RegularStaffBridge };
  return page.regularStaff ?? page.panels;
}

export const desktopBridge = (): RegularStaffBridge => appBridge()!;
