export const SIDEBAR_FEELS = { now: "Now", once: "1 At once", key: "2 Key", pull: "3 Pull" } as const;
export type SidebarFeel = keyof typeof SIDEBAR_FEELS;
const KEY = "panels.try.sidebar-feel";

function stored(): SidebarFeel {
  try {
    const value = localStorage.getItem(KEY);
    if (value && value in SIDEBAR_FEELS) return value as SidebarFeel;
  } catch {}
  return "now";
}

export const sidebarFeel = $state<{ current: SidebarFeel }>({ current: stored() });
export function chooseSidebarFeel(feel: SidebarFeel): void {
  sidebarFeel.current = feel;
  try { localStorage.setItem(KEY, feel); } catch {}
}
