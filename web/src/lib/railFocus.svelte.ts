import { timingProgress } from "./motion/timings";
import { flushSync } from "svelte";
import { wideLayout } from "./stage/frame.svelte";

const KEY = "panels.rail-focus";

export const RAIL_FOCUS_CHOICES = ["Managers only", "Focus", "All"] as const;
export type RailFocusSetting = 0 | 1 | 2;

// Saved numbers still mean All (0), Focus (1) and Managers only (2).
function stored(): RailFocusSetting {
  try {
    const value = localStorage.getItem(KEY);
    if (value === "1") return 1;
    if (value === "2") return 0;
  } catch {}
  return 2;
}

export const railFocus = $state({ setting: stored() });
/** A phone's sidebar has no switch: it shows the Managers alone, whatever the wide layout keeps. */
export function shownRailFocus(): RailFocusSetting {
  return wideLayout.current ? railFocus.setting : 0;
}
let changingSetting = false;

export function setRailFocus(setting: RailFocusSetting): void {
  if (setting === railFocus.setting) return;
  try {
    // Let pending data render first. Only the render caused by this choice gets a row slide.
    flushSync();
    changingSetting = true;
    railFocus.setting = setting;
    flushSync();
  } finally {
    changingSetting = false;
  }
  try { localStorage.setItem(KEY, String(2 - setting)); } catch {}
}

export function cycleRailFocus(): void {
  const next = { 0: 1, 1: 2, 2: 0 } as const;
  setRailFocus(next[railFocus.setting]);
}

export const FOCUS_HIDDEN_GROUPS: ReadonlySet<string> = new Set(["agent", "status_awaiting_approval"]);

type FocusRow = { group?: string; conversation_signal?: { message_for_owner?: boolean } | null };
export function focusVisibleGroups<T extends { key: string; cards: FocusRow[] }>(groups: T[], setting: RailFocusSetting): T[] {
  if (setting === 2) return groups;
  if (setting === 0) return [];
  return groups.flatMap(group => {
    const cards = group.cards.filter(card => !FOCUS_HIDDEN_GROUPS.has(card.group ?? "") || card.conversation_signal?.message_for_owner === true);
    if (cards.length === group.cards.length) return [group];
    return cards.length ? [{ ...group, cards }] : [];
  });
}

export function focusSlideMs(): number {
  return changingSetting && !matchMedia("(prefers-reduced-motion: reduce)").matches ? timingProgress("move").duration : 0;
}
