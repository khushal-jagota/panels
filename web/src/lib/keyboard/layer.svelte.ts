/* Chords are taken before the page sees them; Esc and plain keys wait, and a picker, menu or box
 * keeps one with preventDefault. */
import { untrack } from "svelte";
import { isChord, isTextBox, shortcutFor, type ShortcutId } from "./shortcuts";

export type ShortcutAction = {
  id: ShortcutId;
  run: (from: Element | null) => void;
  available?: (from: Element | null) => boolean;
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
  function late(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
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
      }
      return;
    }
    if (event.repeat || isTextBox(target)) return;
    const id = shortcutFor(event);
    if (id === null || isChord(event)) return;
    const from = activeElement();
    const action = shortcutAction(id, from);
    if (!action) return;
    event.preventDefault();
    action.run(from);
  }

  function early(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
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
    // it removes itself on the next press.
    const after = (seen: Event): void => {
      window.removeEventListener("keydown", after);
      if (seen === event) late(event);
    };
    window.addEventListener("keydown", after);
  }

  window.addEventListener("keydown", early, true);
  return () => window.removeEventListener("keydown", early, true);
}
