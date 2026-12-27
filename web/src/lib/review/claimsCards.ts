import { writable } from "svelte/store";

/** 1 while the card of claims waits. The iPhone app shows no claims, so the server's count of Review has none. */
export const claimsCards = writable<0 | 1>(0);
