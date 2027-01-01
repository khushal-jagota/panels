import { writable } from "svelte/store";

/** The home answers only a newer Mac or Linux app. It says so by the code of an answer or of a closed connection, never by its words. */
export const appTooOld = writable(false);
