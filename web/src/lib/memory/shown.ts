import { writable } from "svelte/store";

/** Older homes can lack the memory API. Wait for the home to report support. */
export const selfImprovingStaffIsShown = writable<boolean | null>(null);
