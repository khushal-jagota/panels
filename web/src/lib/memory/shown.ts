import { writable } from "svelte/store";

/** If this home shows self-improving staff. The server decides (`server/memory/shown.ts`). Null until it answers. */
export const selfImprovingStaffIsShown = writable<boolean | null>(null);
