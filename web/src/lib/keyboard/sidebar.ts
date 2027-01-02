/** Two sides: ← goes to the list, and → goes into the page. In the list ↑ and ↓ walk, and the page follows. */
import { stageSidebar, wideLayout } from "../stage/frame.svelte";
import { walkTo } from "../pageMove/returnPlace";

let on = false, wasHidden = false;
/** The row of the card that Review shows. Its task returns to the card. */
let cardRow: HTMLElement | null = null;
/** The page at the start, for Esc. */
let from = "";
let following: ReturnType<typeof setTimeout> | undefined;
/** The page that the walk opened. */
let walkedTo = "";
/** A held arrow passes many rows. Only the one where it stops opens. */
const FOLLOW_MS = 110;

const MARK = "data-sidebar-keys";
function rows(): HTMLElement[] {
  const all = document.querySelectorAll<HTMLElement>(
    ".workspace-rail a.item-head, .workspace-rail a[data-ticket-id], [data-stage-drawer-box] :is(a[href], button):not([tabindex='-1']), [data-stage-bottom-row] :is(a, button)");
  return [...all].filter((row) => !row.closest("[inert]") && row.checkVisibility({ visibilityProperty: true }));
}
const inSidebar = (element: Element | null): boolean => element?.closest(".workspace-rail, [data-stage-bottom-card]") != null;
export const sidebarHasKeys = (): boolean => on && inSidebar(document.activeElement);

function end(): void {
  if (!on) return;
  on = false;
  clearTimeout(following);
  document.documentElement.removeAttribute(MARK);
  window.removeEventListener("focusin", left, true);
  window.removeEventListener("pointerdown", pressed, true);
  window.removeEventListener("page-leave", moved);
  if (wasHidden) stageSidebar.hidden = true;
}
/** The sidebar button hides the sidebar itself, and a second change here would undo it. */
const pressed = (event: Event): void => { if ((event.target as Element).closest?.("[data-stage-sidebar-button]")) wasHidden = false; end(); };
/** The menu gives the focus back to the row when it closes. */
const left = (event: Event): void => { const to = event.target as Element; if (!inSidebar(to) && !to.closest("dialog")) end(); };
/** ⌘I, ⌘O or the menu opened another page, so the keys belong to that page. */
const moved = (): void => { if (location.hash !== walkedTo) leaveSidebar(); };

function look(row: HTMLElement | undefined): void {
  row?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: "nearest" });
}
function follow(row: HTMLElement | undefined): void {
  look(row);
  clearTimeout(following);
  const to = row === cardRow ? from : row?.getAttribute("href");
  if (to?.startsWith("#")) following = setTimeout(() => { walkedTo = to; walkTo(to); }, FOLLOW_MS);
}
export function enterSidebar(): boolean {
  if (!wideLayout.current) return false;
  wasHidden = stageSidebar.hidden;
  stageSidebar.hidden = false;
  from = location.hash || "#/review";
  const enter = (): void => {
    const all = rows();
    const card = document.querySelector<HTMLAnchorElement>("[data-review-top-decisions]:not([data-deck-leaving] *) :is([data-open-ticket], [data-open-conversation])")?.getAttribute("href");
    const last = card?.split("/").at(-1);
    cardRow = last ? all.find((row) => row.getAttribute("href")?.split("/").at(-1) === last) ?? null : null;
    on = true;
    document.documentElement.setAttribute(MARK, "");
    look(cardRow ?? all.find((row) => row.getAttribute("aria-current") === "page") ?? all.at(0));
    window.addEventListener("focusin", left, true);
    window.addEventListener("pointerdown", pressed, true);
    window.addEventListener("page-leave", moved);
  };
  if (wasHidden) requestAnimationFrame(() => requestAnimationFrame(enter)); else enter();
  return true;
}
export function leaveSidebar(): void {
  (document.activeElement as HTMLElement | null)?.blur();
  end();
}
const isButton = (row: HTMLElement): boolean => !row.getAttribute("href")?.startsWith("#");
/** Go into the page of the row. */
function open(row: HTMLElement): void {
  clearTimeout(following);
  if (isButton(row)) { row.click(); return; }
  const back = row === cardRow;
  leaveSidebar();
  walkTo(row.getAttribute("href")!, back ? from : null);
}
/** True if the sidebar used the key. */
export function sidebarKey(event: KeyboardEvent): boolean {
  if (!sidebarHasKeys() || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  const all = rows(), at = all.indexOf(document.activeElement as HTMLElement), { key } = event;
  const fold = key === "ArrowRight" && all[at]?.ariaExpanded === "false" || key === "ArrowLeft" && all[at]?.ariaExpanded === "true"
    ? all[at]!.parentElement?.querySelector<HTMLElement>("[data-fold]") : null;
  if (fold) { fold.click(); event.preventDefault(); return true; }
  const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
  if (step) follow(all[(at + step + all.length) % all.length]);
  else if (key === "ArrowLeft") { /* Nothing is further left. */ }
  else if (key === "Home") follow(all[0]);
  else if (key === "End") follow(all.at(-1));
  // The row of the card shows the card, so → goes back to it. Enter opens the task.
  else if (key === "ArrowRight" && all[at] === cardRow) { clearTimeout(following); leaveSidebar(); walkTo(from); }
  else if (key === "ArrowRight" || key === "Enter") { if (!event.repeat && all[at]) open(all[at]!); }
  else if (key === "Escape") {
    if (document.querySelector("[data-stage-drawer=settings]")) return false;
    clearTimeout(following);
    leaveSidebar();
    walkTo(from);
  }
  else return false;
  event.preventDefault();
  return true;
}
