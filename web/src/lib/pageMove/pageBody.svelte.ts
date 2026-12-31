import { untrack } from "svelte";
import { announcementDelayRatio } from "../skeleton/config";
import type { PageReads } from "../pageReads";

/** A duration from tokens.css, in milliseconds. */
export function token(name: string, node = document.documentElement): number {
  const value = getComputedStyle(node).getPropertyValue(name).trim();
  return Math.max(0, parseFloat(value) || 0) * (value.endsWith("ms") || !value ? 1 : 1000);
}

export function createPageBody(reads: PageReads, ready: () => boolean) {
  let read = $state(reads.ready);
  const arrived = $derived(read && ready());
  if (!reads.ready) void reads.done.then(() => { read = true; });
  const progress = loadingRegion(() => !arrived);
  $effect(() => () => { reads.cancel(); });
  return {
    get whole() { return arrived && !progress.visible; },
    get placeholder() { return progress.visible; },
    /** Marks a page that has drawn its head and waits for its body. */
    get waiting() { return arrived && !progress.visible ? undefined : ""; },
  };
}

/** A placeholder already on screen holds its place briefly, even across a second read. */
export function loadingRegion(loading: () => boolean, region?: () => HTMLElement | undefined) {
  const state = $state({ visible: false, holding: false, announced: false, wait: 0 });
  let shownAt = 0;
  $effect.pre(() => {
    const pending = loading();
    const node = region?.();
    if (region && !node) return;
    return untrack(() => {
      const ms = (name: string) => token(name, node);
      state.announced = false;
      if (pending) {
        if (state.holding) { state.holding = false; state.announced = true; return; }
        state.wait++;
        const delay = ms("--skeleton-delay");
        const announce = node && setTimeout(() => { state.announced = true; }, delay * announcementDelayRatio);
        const show = setTimeout(() => { state.visible = true; shownAt = performance.now(); }, delay);
        return () => { clearTimeout(announce); clearTimeout(show); };
      }
      if (!state.visible) return;
      const left = ms("--skeleton-hold") - (performance.now() - shownAt);
      if (left <= 0) { state.visible = false; return; }
      state.holding = true;
      const hold = setTimeout(() => { state.visible = false; state.holding = false; }, left);
      return () => clearTimeout(hold);
    });
  });
  return state;
}
