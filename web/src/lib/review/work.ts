import { SvelteMap } from "svelte/reactivity";
import type { MessagePageKey } from "../../../../server/shared/message_pages.ts";

/** Skips select pages for a pass. On an open page every unfinished part counts. */
export function waitingPart<Part extends { id: string; ended: boolean }>(parts: readonly Part[], finished: readonly string[] = []) {
  return parts.find(({ id, ended }) => !ended && !finished.includes(id));
}

/** Each answer page in a message has its own submission. Only an edited form holds a read mark. */
export class ReviewMessageWork {
  readonly forms = new SvelteMap<string, MessagePageKey & { edited: boolean }>();

  constructor(private readonly hasReply: () => boolean) {}

  /** Without `only`, the forms of all messages in the box count. */
  waitsAfter(submitted: readonly MessagePageKey[], typedReply = false, only?: number): boolean {
    if (!typedReply && this.hasReply()) return true;
    for (const { sequence, place, edited } of this.forms.values()) {
      if (only !== undefined && sequence !== only) continue;
      if (submitted.some((page) => page.sequence === sequence && page.place === place)) continue;
      if (edited || (submitted.length && !typedReply)) return true;
    }
    return false;
  }
}

/** The deck clips its contents. Let the stack close the gap before measuring what remains. */
export function revealWork(part: HTMLElement) {
  const viewport = part.closest("[data-deck-scroll]")?.getBoundingClientRect();
  if (!viewport) return;
  const target = part.querySelector<HTMLElement>("[data-answers-scope]:not([data-answered])") ?? part;
  const rect = target.getBoundingClientRect();
  if (rect.top >= viewport.bottom || rect.bottom <= viewport.top) target.scrollIntoView({ block: "nearest" });
}
