import { writable } from "svelte/store";

/** How many cards of the memory wait. The iPhone app shows none of them, so the server's count of Review leaves them out. */
export const memoryCards = writable(0);
