import { writable } from "svelte/store";

/** GitHub did not confirm the end of a login. The row of its account is gone, so the page says it. */
export const loginNotEnded = writable(false);
