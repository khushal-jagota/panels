/** What the one tooltip says about a control, and where it stands. Tooltip.svelte draws it. */
import type { PopoverSide } from "./motion/popover";
import { keyCap, SHORTCUTS, type ShortcutId } from "./keyboard/shortcuts";

/** A control that names itself: with its shortcut, or with a `title`. A frame's title is its name only. */
export const TOOLTIP_CONTROL = "[data-shortcut], [title]:not(iframe)";

/** Takes the control's `title` for as long as the pointer is on it, so that the browser shows no box
 *  of its own. The title stays empty, not absent: an absent one would show the title of a parent.
 *  `changed` runs when the page writes a new title in that time, such as "Copied". */
export function holdTitle(control: HTMLElement, changed: () => void): { text: () => string; release: () => void } {
  let text = "";
  const take = () => {
    const title = control.getAttribute("title");
    if (title === "" && text) return;
    text = title ?? "";
    if (title) control.setAttribute("title", "");
  };
  take();
  const watch = new MutationObserver(() => {
    const before = text;
    take();
    if (text !== before) changed();
  });
  watch.observe(control, { attributes: true, attributeFilter: ["title"] });
  return {
    text: () => text,
    release() {
      if (watch.takeRecords().length) take();
      watch.disconnect();
      if (text) control.setAttribute("title", text);
    },
  };
}

export type TooltipWords = { label: string; keys: string };
export function tooltipWords(control: HTMLElement, title: string): TooltipWords | null {
  const shortcut = SHORTCUTS[control.dataset.shortcut as ShortcutId];
  const label = shortcut
    ? control.dataset.shortcutLabel || title || control.getAttribute("aria-label") || control.textContent?.trim() || ""
    : title;
  return label ? { label, keys: shortcut ? shortcut.keys.map((glyphs) => keyCap(glyphs)).join(" ") : "" } : null;
}

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width" | "height">;
type Size = { width: number; height: number };
const GAP = 6;
const MARGIN = 8;
/** `--tooltip-width`. The rows of one menu differ, so the side is chosen for the widest tooltip. */
const WIDEST = 260;

/** Below the control, or above when there is no room. For a row of a menu, beside the menu, on one
 *  side for the whole menu. Over a wide control it stands near the pointer. */
export function placeTooltip(control: Box, menu: Box | null, tip: Size, screen: Size, pointerX: number): { left: number; top: number; side: PopoverSide } {
  const within = (value: number, size: number, room: number) => Math.max(MARGIN, Math.min(room - size - MARGIN, value));
  const right = menu !== null && menu.right + GAP + WIDEST <= screen.width - MARGIN;
  const left = menu !== null && !right && menu.left - GAP - tip.width >= MARGIN;
  if (menu && (right || left)) return {
    left: right ? menu.right + GAP : menu.left - GAP - tip.width,
    top: within(control.top + control.height / 2 - tip.height / 2, tip.height, screen.height),
    side: right ? "right" : "left",
  };
  // In a window too narrow for a side, it stands clear of the whole menu.
  const clear = menu ?? control;
  const below = clear.bottom + GAP + tip.height <= screen.height - MARGIN;
  const middle = control.width > WIDEST ? Math.max(control.left + 20, Math.min(control.right - 20, pointerX)) : control.left + control.width / 2;
  return {
    left: within(middle - tip.width / 2, tip.width, screen.width),
    top: within(below ? clear.bottom + GAP : clear.top - GAP - tip.height, tip.height, screen.height),
    side: below ? "bottom" : "top",
  };
}
