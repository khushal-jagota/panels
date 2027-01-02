import type { Snippet } from "svelte";
import type { PageMenuEntry } from "../pageHeader/contracts";

/** What a view adds to the place that shows it. */
export type AddedByView = { controls?: Snippet; menu: PageMenuEntry[][]; noMessageBox: boolean };
export const THING_PLACE = Symbol("the place that shows a thing");
/** Puts it there, and gives back how to take it away. */
export type ThingPlace = (added: AddedByView) => () => void;
