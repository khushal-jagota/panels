/* Chords are taken before the page sees them; Esc and plain keys wait, and a picker, menu or box
 * keeps one with preventDefault. */
import { untrack } from "svelte";
import { isChord, isMacPlatform, isTextBox, shortcutFor, type ShortcutId } from "./shortcuts";
import { isPageBox, pageBox } from "./pageBox";
import { goBack } from "../pageMove/returnPlace";
import { enterSidebar, sidebarKey } from "./sidebar";
import { scrollPage } from "./scrollPage";

export type ShortcutAction = {
  id: ShortcutId;
  run: (from: Element | null) => void;
  available?: (from: Element | null) => boolean;
  /** The control that this press works on, if it changes. The sign stands there while ⌘ is held. */
  target?: (from: Element | null) => Element | null;
  label?: () => string;
  detail?: () => string;
};

// Raw: the entries are the owners' own objects, so an unregister finds the one it added.
const registry = $state.raw<{ actions: readonly ShortcutAction[] }>({ actions: [] });

/**
 * Registration is untracked, so an owner that registers from an effect does not depend on the
 * list.
 */
export function registerShortcut(action: ShortcutAction): () => void {
  untrack(() => { registry.actions = [...registry.actions, action]; });
  return () => untrack(() => { registry.actions = registry.actions.filter((entry) => entry !== action); });
}

export function shortcutAction(id: ShortcutId, from: Element | null = null): ShortcutAction | undefined {
  const actions = registry.actions;
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    const action = actions[index];
    if (action.id === id && (action.available?.(from) ?? true)) return action;
  }
  return undefined;
}

export function runShortcut(id: ShortcutId, from: Element | null = null): boolean {
  const action = shortcutAction(id, from);
  if (!action) return false;
  action.run(from);
  return true;
}

const closers: Array<() => boolean> = [];
export function registerEscapeCloser(close: () => boolean): () => void {
  closers.push(close);
  return () => {
    const index = closers.indexOf(close);
    if (index >= 0) closers.splice(index, 1);
  };
}

export const keyboardOverlay = $state<{ open: "commands" | "sheet" | null }>({ open: null });

function activeElement(): Element | null {
  const element = document.activeElement;
  return element && element !== document.body ? element : null;
}

function inPageLayer(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[role="listbox"], [role="menu"], [aria-modal="true"], dialog[open]') !== null;
}

/**
 * Install after any capture listener that must see keys first, such as the update cover's block.
 */
export function installKeyboardLayer(): () => void {
  // A control that a key or the app gave the focus keeps Enter, Space and the arrows. One that a click left behind does not.
  let tabbed = false, pointerAt = -Infinity;
  const onFocus = (): void => { tabbed = performance.now() - pointerAt > 500; };
  const onPointer = (): void => { tabbed = false; pointerAt = performance.now(); };
  const CONTROL = "button, a[href], summary, select, input, video, audio, [role=button], [role=switch], [role=slider], [role=separator], [role=radio], [role=tab], [role=option]";
  const OWN_ARROWS = "select, video, audio, [role=slider], [role=separator], [role=radio], [role=tab], [role=option], input[type=radio], input[type=range]";

  /** An empty box of the page needs no Enter and no arrows, so the page has them. */
  const emptyBox = (target: EventTarget | null): boolean =>
    target instanceof HTMLTextAreaElement && isPageBox(target) && target.value === "" && !target.closest(".chat-box")?.querySelector("[data-attachment], .attachment");

  function press(event: KeyboardEvent, id: ShortcutId): boolean {
    const from = activeElement();
    const action = shortcutAction(id, from);
    if (!action) return false;
    event.preventDefault();
    action.run(from);
    return true;
  }

  /** The two buttons after a note: the arrows go from one to the other. */
  function besideInRow(event: KeyboardEvent): boolean {
    const row = event.target instanceof Element ? event.target.closest("[data-decision-row]") : null;
    if (!row || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return false;
    const buttons = [...row.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]")];
    const at = buttons.indexOf(event.target as HTMLElement) + (event.key === "ArrowRight" ? 1 : -1);
    buttons[at]?.focus();
    event.preventDefault();
    return true;
  }

  function late(event: KeyboardEvent): void {
    const inEmptyBox = emptyBox(event.target);
    if (event.defaultPrevented && !(inEmptyBox && event.key === "Enter")) return;
    const target = event.target;
    if (inPageLayer(target)) return;
    if (event.key === "Escape") {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      for (let index = closers.length - 1; index >= 0; index -= 1) {
        if (closers[index]()) { event.preventDefault(); return; }
      }
      if (isTextBox(target) && target instanceof HTMLElement) {
        event.preventDefault();
        target.blur();
        return;
      }
      const note = target instanceof Element && target.closest("[data-decision-row]") ? pageBox() : null;
      if (note instanceof HTMLTextAreaElement && note.value.trim()) { event.preventDefault(); note.focus(); return; }
      if (note && target instanceof HTMLElement) { event.preventDefault(); target.blur(); return; }
      if (goBack() || enterSidebar()) event.preventDefault();
      return;
    }
    if (isTextBox(target) && !inEmptyBox) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const control = !inEmptyBox && tabbed && target instanceof Element && target.closest(CONTROL) !== null;
    const { key } = event;
    if (key === " " || key === "PageDown" || key === "PageUp" || key === "Home" || key === "End") {
      if (inEmptyBox || (control && key === " ")) return;
      if (scrollPage(key === " " ? event.shiftKey ? "PageUp" : "PageDown" : key, event.repeat)) event.preventDefault();
      return;
    }
    if (key === "Tab") {
      if (event.shiftKey || inEmptyBox || (tabbed && activeElement()?.closest(CONTROL))) return;
      if (runShortcut("box")) event.preventDefault();
      return;
    }
    if (besideInRow(event)) return;
    if (control && (key === "Enter" || (target as Element).closest(OWN_ARROWS))) return;
    const id = shortcutFor(event);
    if (id !== null && !isChord(event)) {
      if (inEmptyBox && id === "sheet") return;
      if (event.repeat && id !== "up" && id !== "down") { event.preventDefault(); return; }
      press(event, id);
      return;
    }
    // A letter belongs in the page's box. The box has the focus before the browser writes the letter.
    if (!inEmptyBox && (key.length === 1 || key === "Dead")) runShortcut("box");
  }

  let waiting: ((seen: Event) => void) | null = null;
  function early(event: KeyboardEvent): void {
    if (waiting) window.removeEventListener("keydown", waiting);
    waiting = null;
    if (event.key === "Tab") pointerAt = -Infinity;
    const writes = !keyboardOverlay.open && !isTextBox(event.target) && !inPageLayer(event.target);
    if (event.isComposing || event.keyCode === 229) {
      if (writes) runShortcut("box");
      return;
    }
    // Its rows have keys of their own, such as Esc for a preview, so this comes first.
    if (!keyboardOverlay.open && sidebarKey(event)) { event.stopPropagation(); return; }
    if (writes && event.key.toLowerCase() === "v" && !event.altKey && !event.shiftKey && (isMacPlatform() ? event.metaKey : event.ctrlKey))
      runShortcut("box");
    if (isChord(event)) {
      const id = shortcutFor(event)!;
      if (keyboardOverlay.open && !(id === "commands" || (id === "sheet" && keyboardOverlay.open === "sheet"))) return;
      if (!keyboardOverlay.open && inPageLayer(event.target)) return;
      const from = activeElement();
      const action = shortcutAction(id, from);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) action.run(from);
      return;
    }
    if (keyboardOverlay.open) return;
    // Esc and plain keys run last, in a per-press listener that a stopped press never reaches, so
    // the next press removes it, or it would hold what the stopped press closed.
    const after = waiting = (seen: Event): void => {
      window.removeEventListener("keydown", after);
      if (seen === event) late(event);
    };
    window.addEventListener("keydown", after);
  }

  window.addEventListener("keydown", early, true);
  window.addEventListener("focusin", onFocus, true);
  window.addEventListener("pointerdown", onPointer, true);
  return () => {
    window.removeEventListener("keydown", early, true);
    window.removeEventListener("focusin", onFocus, true);
    window.removeEventListener("pointerdown", onPointer, true);
  };
}
