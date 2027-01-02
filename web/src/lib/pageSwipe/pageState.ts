import { pageScroll } from "./pagePlace.svelte";

/** Every kind of dialog and menu, whatever element draws it. A tooltip or a hover preview is not one. */
const LAYER = "dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true'], [role='menu'], :popover-open:not([role='tooltip'], [data-tooltip], .rail-hover-panel)";
export const layerIsOpen = () => [...document.querySelectorAll(LAYER)].some((layer) => layer.checkVisibility({ visibilityProperty: true }));

/** Which ways this element, or one around it, can still scroll sideways. */
export function sidewaysRoom(target: Element | null): { back: boolean; forward: boolean } {
  const room = { back: false, forward: false };
  for (let node = target; node; node = node.parentElement) {
    const most = node.scrollWidth - node.clientWidth;
    if (most <= 1) continue;
    const overflow = node.ownerDocument.defaultView?.getComputedStyle(node).overflowX;
    const scrolls = overflow === "auto" || overflow === "scroll" || node === node.ownerDocument.scrollingElement && overflow !== "hidden";
    if (!scrolls) continue;
    room.back ||= node.scrollLeft > 0;
    room.forward ||= node.scrollLeft < most - 1;
  }
  return room;
}

/** HTML that has its place on the screen and is not drawn yet. Off the screen it does not load at all. */
const htmlLoads = (page: HTMLElement) => [...page.querySelectorAll("[data-html-loading]")].some((wait) => {
  const box = wait.getBoundingClientRect();
  return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight && wait.checkVisibility({ visibilityProperty: true });
});

/** The hidden conversation can start loading before the dock reports its state. */
export function pageLoads(page: HTMLElement, conversation = false): boolean {
  if (page.querySelector("[data-page-body-waiting], [data-artifact-waiting], [data-ticket-artifact] .managed-html-document:not([data-file-ready])") || htmlLoads(page)) return true;
  if (conversation) return !page.querySelector("[data-conversation-dock-state='opened']") ||
    !!page.querySelector("[data-conversation-pane] [aria-busy='true']");
  // The outer module can finish before the inner page mounts. Only loaders
  // inside the reading area can change its height. The hidden dock cannot.
  const reading = pageScroll(page);
  if (reading) {
    if (reading.classList.contains("skeleton-content") && !reading.firstElementChild) return true;
    return !!reading.querySelector(".skeleton-region[aria-busy='true']");
  }
  return !!page.querySelector(".skeleton-region--fill[aria-busy='true'], [data-review-loaded='false']");
}
