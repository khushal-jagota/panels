import { visit } from "../pageMove/visit";

/** Esc returns to a card from its task, and from Settings to the page before. There is no longer way back: after that comes the sidebar. */
let before: string | null = null;
let quiet = false;
let keep = false;

const kind = (hash: string): "review" | "settings" | "other" => hash.startsWith("#/settings") ? "settings" : hash.startsWith("#/review") || hash.length < 3 ? "review" : "other";
export function startPlaces(): () => void {
  const changed = (event: HashChangeEvent): void => {
    const left = new URL(event.oldURL).hash || "#/review";
    if (keep) keep = false;
    else if (quiet) quiet = false;
    else if (kind(location.hash) === "settings") { if (kind(left) !== "settings") before = left; }
    else before = kind(left) === "review" && kind(location.hash) === "other" && document.querySelector("[data-review-empty]") === null ? left : null;
  };
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
}
/** Go somewhere without a step for Esc, as a walk through the list does. */
export function goQuietly(hash: string): void {
  if (location.hash === hash) return;
  quiet = true;
  before = null;
  visit(hash);
}
export function forgetPlaces(): void { before = null; quiet = true; setTimeout(() => { quiet = false; }, 300); }
export function comeBackTo(hash: string): void { before = hash || "#/review"; quiet = false; keep = true; setTimeout(() => { keep = false; }, 300); }
export function goBack(): boolean {
  const to = before;
  before = null;
  if (to === null || to === location.hash) return false;
  quiet = true;
  visit(to);
  return true;
}
