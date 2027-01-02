import { address_of } from "../things";

/** The address of the notebook itself. Each page and list has one below it. */
export const NOTEBOOK = "#/docs";
const LAST = "panels.notebook-last-place";

/** What the person had open last, also before a reload. */
export function lastPlace(): string {
  try { return localStorage.getItem(LAST) ?? NOTEBOOK; } catch { return NOTEBOOK; }
}
export function rememberPlaceInNotebook(hash: string): void {
  if (hash.startsWith(`${NOTEBOOK}/`)) try { localStorage.setItem(LAST, hash); } catch { /* Storage can be disabled. */ }
}
export function forgetPlaceInNotebook(thing: { kind: "page" | "list"; id: string }): void {
  if (lastPlace() === address_of(thing)) try { localStorage.removeItem(LAST); } catch { /* Storage can be disabled. */ }
}
/** A label is a setting, so it has no address of Things. This is the one of the screen with all its pages. */
export const labelAddress = (id: string): string => `${NOTEBOOK}/label/${encodeURIComponent(id)}`;
