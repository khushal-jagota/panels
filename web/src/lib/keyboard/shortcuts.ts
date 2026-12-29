export type ShortcutId =
  | "commands" | "review" | "usage" | "settings" | "sidebar" | "focus" | "box" | "sheet"
  | "conversation" | "lens" | "approve" | "sendBack" | "skip" | "openTicket" | "reviewNew" | "reviewSkipped" | "reorganize";

type Shortcut = { keys: readonly string[]; chord: boolean; aria: string };

export const SHORTCUTS: Readonly<Record<ShortcutId, Shortcut>> = {
  commands: { keys: ["⌘K"], chord: true, aria: "Mod+K" },
  review: { keys: ["⌘I"], chord: true, aria: "Mod+I" },
  usage: { keys: ["⌘U"], chord: true, aria: "Mod+U" },
  settings: { keys: ["⌘,"], chord: true, aria: "Mod+Comma" },
  sidebar: { keys: ["⌃⌘S"], chord: true, aria: "Sidebar" },
  focus: { keys: ["⇧F"], chord: false, aria: "Shift+F" },
  box: { keys: ["/"], chord: false, aria: "/" },
  sheet: { keys: ["?"], chord: false, aria: "?" },
  conversation: { keys: ["⌘J"], chord: true, aria: "Mod+J" },
  lens: { keys: ["F"], chord: false, aria: "F" },
  approve: { keys: ["⌘↩"], chord: true, aria: "Mod+Enter" },
  sendBack: { keys: ["⇧⌘↩"], chord: true, aria: "Shift+Mod+Enter" },
  skip: { keys: ["S"], chord: false, aria: "S" },
  openTicket: { keys: ["O"], chord: false, aria: "O" },
  reviewNew: { keys: ["N"], chord: false, aria: "N" },
  reorganize: { keys: [], chord: false, aria: "" },
  reviewSkipped: { keys: ["⇧S"], chord: false, aria: "Shift+S" },
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "";
  return /Mac|iPhone|iPad|iPod/i.test(platform) || !/Win|Linux|CrOS|Android/i.test(platform);
}

export function keyCap(glyphs: string, mac = isMacPlatform()): string {
  if (mac) return glyphs;
  return glyphs
    .replace("⌃⌘S", "Ctrl+Shift+S")
    .replace("⇧⌘", "Ctrl+Shift+")
    .replace(/⌘/g, "Ctrl+")
    .replace(/⇧/g, "Shift+")
    .replace(/↩/g, "Enter");
}

export function shortcutCaps(id: ShortcutId, mac = isMacPlatform()): string[] {
  return SHORTCUTS[id].keys.map((glyphs) => keyCap(glyphs, mac));
}

export function ariaKeyShortcuts(id: ShortcutId, mac = isMacPlatform()): string {
  const aria = SHORTCUTS[id].aria;
  if (aria === "Sidebar") return mac ? "Control+Meta+S" : "Control+Shift+S";
  return aria.replace("Mod", mac ? "Meta" : "Control");
}

export function shortcutAttributes(id: ShortcutId, label?: string): Record<string, string> {
  return { "data-shortcut": id, "aria-keyshortcuts": ariaKeyShortcuts(id), ...(label ? { "data-shortcut-label": label } : {}) };
}

type Press = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function shortcutFor(press: Press, mac = isMacPlatform()): ShortcutId | null {
  if (press.altKey) return null;
  const key = press.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const sidebar = mac ? press.ctrlKey && press.metaKey && !press.shiftKey : press.ctrlKey && !press.metaKey && press.shiftKey;
  if (sidebar && lower === "s") return "sidebar";
  const mod = mac ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
  if (mod) {
    if (key === "Enter") return press.shiftKey ? "sendBack" : "approve";
    // Some layouts need Shift for "/".
    if (key === "/") return "sheet";
    if (press.shiftKey) return null;
    if (lower === "k") return "commands";
    if (lower === "i") return "review";
    if (lower === "u") return "usage";
    if (key === ",") return "settings";
    if (lower === "j") return "conversation";
    return null;
  }
  if (press.metaKey || press.ctrlKey) return null;
  if (key === "?") return "sheet";
  if (key === "/") return "box";
  if (press.shiftKey) {
    if (lower === "s") return "reviewSkipped";
    return lower === "f" ? "focus" : null;
  }
  if (lower === "n") return "reviewNew";
  if (lower === "f") return "lens";
  if (lower === "s") return "skip";
  if (lower === "o") return "openTicket";
  return null;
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
