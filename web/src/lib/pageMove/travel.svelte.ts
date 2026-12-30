import { untrack } from "svelte";
import { COMPACT_LAYOUT_MEDIA_QUERY } from "../compactLayout";
import type { ConversationState } from "../conversation/conversationState";
import { dialogClosing } from "../motion/presence";
import { pageLevel, type PageLevel } from "../phone/pageLevel";
import { createPhoneHistory, replaceAddress, type PhoneLayer, type PhoneMove, type PhonePlace } from "./phoneHistory";

export { replaceAddress };
export type { PhoneLayer, PhoneMove, PhonePlace };

/** Where a phone is. `on` is false in the wide layout, which has none of this. */
export const phonePlace = $state<{ on: boolean; layer: PhoneLayer | null; hash: string }>({ on: false, layer: null, hash: "" });

let history: ReturnType<typeof createPhoneHistory> | null = null;
let returned = false;
let dropped: (() => void) | null = null;
export function onDroppedStep(cancel: () => void): () => void {
  dropped = cancel;
  return () => { dropped = null; };
}
let managerOf: (ticketId: string) => string | null = () => null;
const listeners = new Set<(move: PhoneMove) => void>();

/** Hears each move before the page changes. */
export function onPhoneMove(listener: (move: PhoneMove) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function knowTicketManagers(read: (ticketId: string) => string | null): void { managerOf = read; }

export function phonePageLevel(hash: string): PageLevel { return pageLevel(hash, managerOf); }

function show(): void {
  phonePlace.on = history !== null;
  phonePlace.layer = history?.at.layer ?? null;
  phonePlace.hash = history?.at.hash ?? "";
}

function moved(move: PhoneMove): void {
  returned = move.returns;
  for (const listener of [...listeners]) listener(move);
  show();
}

/** Safari slides the page itself for a swipe from its edge, and older versions do not say so. */
const safariSlides = () => CSS.supports("-webkit-touch-callout", "none");

export function lookAtPhoneHistory(event?: Event): void {
  history?.look((event as { hasUAVisualTransition?: boolean } | undefined)?.hasUAVisualTransition === true || safariSlides());
}

/** Runs before the first page is drawn, because the page reads its layer as it starts. */
export function startPhoneTravel(): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY);
  const follow = () => {
    if (media.matches === (history !== null)) return;
    if (media.matches) {
      const reloaded = (window.history.state as { phone?: unknown } | null)?.phone !== undefined;
      history = createPhoneHistory(window, moved, () => dropped?.());
      returned = reloaded;
    } else {
      const left = history;
      history = null;
      left?.end();
    }
    show();
  };
  follow();
  media.addEventListener("change", follow);
  return () => {
    media.removeEventListener("change", follow);
  };
}

/** The conversation as the entry holds it, on a page that the reader comes back to. */
export function returnedConversationState(): ConversationState | null {
  if (!history || !returned) return null;
  return history.at.layer === "conversation" ? "opened" : "rest";
}

/** The page here, and the entry that one level out leads to. */
export function phoneWayOut(): { at: PhonePlace; to: Pick<PhonePlace, "n" | "hash"> } | null {
  if (!history) return null;
  const { at } = history, level = phonePageLevel(at.hash);
  if (at.layer) return { at, to: { n: at.n - 1, hash: at.hash } };
  if (level.parent === null) return null;
  const steps = at.n > 0 && at.before !== null && (at.before === level.parent || !stepsExactly(level));
  return { at, to: steps ? { n: at.n - 1, hash: at.before! } : { n: at.n, hash: level.parent } };
}
/** A file closes to its own page, and a button with a name goes to the page that it names. */
const stepsExactly = (level: PageLevel) => level.file || level.label !== null;

export function openSidebar(): void { history?.open("sidebar"); }
export function closeSidebar(): void { history?.close("sidebar"); }
/** For a page that is gone. */
export function replacePage(hash: string): void { if (history) history.replacePage(hash); else replaceAddress(hash); }
export function chooseInSidebar(hash: string): void { history?.choose(hash); }

/** One level out: the layer closes, a page goes to the one before it, and a root opens the sidebar. */
export function goOut(): void {
  if (!history) return;
  history.look();
  const level = phonePageLevel(history.at.hash);
  if (history.at.layer) history.close(history.at.layer);
  else if (level.parent === null) openSidebar();
  else history.out(level.parent, stepsExactly(level));
}

/** Gives a layer that a page opens its own entry, so Back closes it. Call it as a component starts.
 *  `isOpen` gives null for a layer that cannot open. */
export function keepLayer(layer: PhoneLayer, isOpen: () => boolean | null, set: (open: boolean) => void): void {
  let first = true;
  // Before the page draws the change, so a copy of it still shows how it was.
  $effect.pre(() => {
    const open = isOpen();
    if (!phonePlace.on || open === null) return;
    untrack(() => { if (open) history?.open(layer, first && layer === "conversation"); else history?.close(layer); });
    first = false;
  });
  $effect(() => onPhoneMove(({ from, to, covers }) => {
    if (from.layer === layer && !covers || to.layer === layer) set(to.layer === layer);
  }));
}

/** `<dialog {@attach closesWithBack}>`: on a phone, Back closes the sheet and not the page under it. */
export function closesWithBack(dialog: HTMLDialogElement): () => void {
  const follow = () => { if (dialog.open) history?.open("sheet"); else history?.close("sheet"); };
  const watch = new MutationObserver(follow);
  watch.observe(dialog, { attributeFilter: ["open"] });
  const stop = onPhoneMove(({ from, to }) => {
    if (from.layer !== "sheet" || to.layer === "sheet" || !dialog.open) return;
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    // A sheet can refuse to close, and then Back must reach it again.
    queueMicrotask(() => { if (dialog.open && !dialogClosing(dialog)) follow(); });
  });
  return () => { watch.disconnect(); stop(); if (dialog.open) history?.close("sheet"); };
}
