import { SvelteMap } from "svelte/reactivity";
import type { PagePart } from "./arrivals";

/** Skips select pages for a pass. On an open page every unfinished part counts. */
export function waitingPart(parts: readonly PagePart[], finished: readonly string[] = []) {
  return parts.find(({ id, ended }) => !ended && !finished.includes(id));
}

/** Each answer page in a message has its own submission. Only an edited form holds a read mark. */
export class ReviewMessageWork {
  readonly forms = new SvelteMap<number, boolean>();

  constructor(private readonly hasReply: () => boolean) {}

  waitsAfter(submitted: readonly number[], typedReply = false): boolean {
    if (!typedReply && this.hasReply()) return true;
    for (const [place, edited] of this.forms) {
      if (submitted.includes(place)) continue;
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
