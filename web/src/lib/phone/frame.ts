import { layerIsOpen, sidewaysRoom } from "../pageSwipe/pageState";
import { BROWSER_EDGE_PX } from "./config";
import { followDrag, type Moved } from "./drag";
import { leftDrag } from "./leftDrag";
import { createPhonePages } from "./pages";
import { createPhoneSidebar } from "./sidebar";
import { closeSidebar, goOut, onPhoneMove, openSidebar, phonePageLevel, phonePlace, phoneWayOut } from "./travel.svelte";

/** The app on the Home Screen has no browser that takes the edge. */
const installed = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

function keepsItsFinger(target: Element, frame: HTMLElement, way: "back" | "forward" = "back"): boolean {
  if (target.closest("input[type='range']") || sidewaysRoom(target)[way]) return true;
  for (let node: Element | null = target; node && node !== frame; node = node.parentElement) if (getComputedStyle(node).touchAction === "none") return true;
  return false;
}

/** Starts what a phone has in place of a sidebar beside the page: the sidebar as a drawer, the pages
 *  that move, and the finger that moves both. */
export function startPhoneFrame({ sidebar: panel, scrim, frame, page, copies }: {
  sidebar: HTMLElement; scrim: HTMLElement; frame: HTMLElement; page: HTMLElement; copies: HTMLElement;
}, copyStands: (hash: string) => boolean): () => void {
  const pages = createPhonePages({ frame, page, layer: copies, copyStands, isPushed: ({ hash }) => phonePageLevel(hash).parent !== null });
  const sidebar = createPhoneSidebar(panel, scrim, (open) => { if (open) openSidebar(); else closeSidebar(); });

  function choose({ direction, x, target }: { direction: 1 | -1; x: number; target: Element }): Moved | null {
    const way = phoneWayOut();
    if (direction < 0) {
      if (x > window.innerWidth - BROWSER_EDGE_PX || phonePlace.layer || layerIsOpen() || keepsItsFinger(target, frame, "forward")) return null;
      return leftDrag();
    }
    if (x < BROWSER_EDGE_PX && !(installed() && !way)) return null;
    // An open file has its own way out.
    if (phonePlace.layer !== "conversation" && (phonePlace.layer || phonePageLevel(phonePlace.hash).file)) return null;
    if (layerIsOpen() || keepsItsFinger(target, frame)) return null;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return way ? pages.drag(way.at, way.to, goOut) : sidebar.drag();
  }

  const stops = [
    onPhoneMove((move) => {
      pages.moved(move);
      const was = move.from.layer === "sidebar", is = move.to.layer === "sidebar";
      if (was === is) return;
      sidebar.go(is, !move.slides);
      if (is) requestAnimationFrame(() => panel.focus({ preventScroll: true }));
      else if (panel.contains(document.activeElement)) requestAnimationFrame(() => page.querySelector<HTMLElement>("[data-phone-top-button]")?.focus({ preventScroll: true }));
    }),
    followDrag(frame, choose),
    followDrag(panel, ({ target }) => keepsItsFinger(target, panel) ? null : sidebar.drag()),
    followDrag(scrim, () => sidebar.drag()),
  ];
  if (phonePlace.layer === "sidebar") sidebar.go(true, true);
  return () => {
    for (const stop of stops) stop();
    pages.destroy();
    sidebar.destroy();
  };
}
