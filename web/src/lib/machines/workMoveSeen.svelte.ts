import { SvelteMap, SvelteSet } from "svelte/reactivity";

export const PAGE_STARTED_AT_MS = Date.now();
export const seenWorkMoves = new SvelteSet<string>();
export const workMoveSources = new SvelteMap<string, string>();
