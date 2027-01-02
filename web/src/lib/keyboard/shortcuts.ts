export type ShortcutId =
  | "commands" | "review" | "calendar" | "usage" | "settings" | "sidebar" | "focus" | "box" | "sheet"
  | "conversation" | "lens" | "approve" | "sendBack" | "skip" | "openTicket" | "reviewNew" | "reviewSkipped"
  | "previous" | "go" | "up" | "down";

type Shortcut = { keys: readonly string[]; chord: boolean; aria: string };

export const SHORTCUTS: Readonly<Record<ShortcutId, Shortcut>> = {
  commands: { keys: ["⌘K"], chord: true, aria: "Mod+K" },
  review: { keys: ["⌘I"], chord: true, aria: "Mod+I" },
  calendar: { keys: ["⌘J"], chord: true, aria: "Mod+J" },
  usage: { keys: ["⌘U"], chord: true, aria: "Mod+U" },
  settings: { keys: ["⌘,"], chord: true, aria: "Mod+Comma" },
  sidebar: { keys: ["⌘B"], chord: true, aria: "Mod+B" },
  focus: { keys: [], chord: false, aria: "" },
  box: { keys: ["tab"], chord: false, aria: "Tab" },
  sheet: { keys: ["?"], chord: false, aria: "?" },
  conversation: { keys: ["↩"], chord: false, aria: "Enter" },
  lens: { keys: [], chord: false, aria: "" },
  approve: { keys: ["⌘↩"], chord: true, aria: "Mod+Enter" },
  sendBack: { keys: ["⇧⌘↩"], chord: true, aria: "Shift+Mod+Enter" },
  skip: { keys: ["→"], chord: false, aria: "ArrowRight" },
  openTicket: { keys: ["⌘O"], chord: true, aria: "Mod+O" },
  reviewNew: { keys: ["↩"], chord: false, aria: "Enter" },
  reviewSkipped: { keys: [], chord: false, aria: "" },
  previous: { keys: ["←"], chord: false, aria: "ArrowLeft" },
  go: { keys: ["↩"], chord: false, aria: "Enter" },
  up: { keys: ["↑"], chord: false, aria: "ArrowUp" },
  down: { keys: ["↓"], chord: false, aria: "ArrowDown" },
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "";
  return /Mac|iPhone|iPad|iPod/i.test(platform) || !/Win|Linux|CrOS|Android/i.test(platform);
}

export function keyCap(glyphs: string, mac = isMacPlatform()): string {
  if (mac) return glyphs;
  return glyphs
    .replace("⇧⌘", "Ctrl+Shift+")
    .replace(/⌘/g, "Ctrl+")
    .replace(/⌥/g, "Alt+")
    .replace(/⇧/g, "Shift+")
    .replace(/↩/g, "Enter");
}

export function shortcutCaps(id: ShortcutId, mac = isMacPlatform()): string[] {
  return SHORTCUTS[id].keys.map((glyphs) => keyCap(glyphs, mac));
}

export function ariaKeyShortcuts(id: ShortcutId, mac = isMacPlatform()): string {
  const aria = SHORTCUTS[id].aria;
  return aria.replace("Mod", mac ? "Meta" : "Control");
}

export function shortcutAttributes(id: ShortcutId, label?: string): Record<string, string> {
  return { "data-shortcut": id, ...(ariaKeyShortcuts(id) ? { "aria-keyshortcuts": ariaKeyShortcuts(id) } : {}), ...(label ? { "data-shortcut-label": label } : {}) };
}

type Press = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function shortcutFor(press: Press, mac = isMacPlatform()): ShortcutId | null {
  if (press.altKey) return null;
  const key = press.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const mod = mac ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
  if (mod) {
    if (key === "Enter") return press.shiftKey ? "sendBack" : "approve";
    // Some layouts need Shift for "/".
    if (key === "/") return "sheet";
    if (press.shiftKey) return null;
    if (key === ",") return "settings";
    return ({ k: "commands", i: "review", j: "calendar", u: "usage", b: "sidebar", o: "openTicket" } as const)[lower] ?? null;
  }
  if (press.metaKey || press.ctrlKey) return null;
  if (key === "?") return "sheet";
  if (press.shiftKey) return null;
  return ({ Enter: "go", ArrowRight: "skip", ArrowLeft: "previous", ArrowUp: "up", ArrowDown: "down" } as const)[key] ?? null;
}

export function isChord(press: Press, mac = isMacPlatform()): boolean {
  const id = shortcutFor(press, mac);
  if (id === null) return false;
  if (id === "sheet") return press.metaKey || press.ctrlKey;
  return SHORTCUTS[id].chord;
}

export function isTextBox(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  return element.isContentEditable || element.closest(
    "input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), [role=\"textbox\"]"
  ) !== null;
}
