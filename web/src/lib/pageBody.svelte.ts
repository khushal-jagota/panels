import type { PageReads } from "./pageReads";

/** A duration from tokens.css, in milliseconds. */
export function token(name: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return Math.max(0, parseFloat(value) || 0) * (value.endsWith("ms") || !value ? 1 : 1000);
}

export function createPageBody(reads: PageReads, ready: () => boolean) {
  let comesLate = $state(!reads.ready);
  let read = $state(reads.ready);
  let placeholder = $state(false);
  let shownAt = 0;
  const arrived = $derived(read && ready());
  if (!reads.ready) void reads.done.then(() => { read = true; });
  // A page can also wait when its reads are ready, because it does not show an old copy.
  $effect.pre(() => {
    if (arrived) return;
    comesLate = true;
    const delay = setTimeout(() => { placeholder = true; shownAt = performance.now(); }, token("--skeleton-delay"));
    return () => clearTimeout(delay);
  });
  $effect.pre(() => {
    if (!arrived || !placeholder) return;
    const rest = token("--skeleton-hold") - (performance.now() - shownAt);
    if (rest <= 0) { placeholder = false; return; }
    const hold = setTimeout(() => { placeholder = false; }, rest);
    return () => clearTimeout(hold);
  });
  $effect(() => () => { reads.cancel(); });
  return {
    get comesLate() { return comesLate; },
    get whole() { return arrived && !placeholder; },
    get placeholder() { return placeholder; },
    /** Marks a page that has drawn its head and waits for its body. */
    get waiting() { return arrived && !placeholder ? undefined : ""; },
  };
}
