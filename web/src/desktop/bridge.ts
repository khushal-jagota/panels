import type { RegularStaffBridge } from "../../../desktop/src/bridge";

export function desktopBridge(): RegularStaffBridge {
  return (window as unknown as Window & { panels: RegularStaffBridge }).panels;
}
