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

const BUSY = ":is(.skeleton-region, .skeleton, .conversation-transcript-region)[aria-busy='true'], [data-page-body-waiting]";

/** Whether a part that the reader sees still loads. A conversation at rest says that its hidden
 *  transcript loads for as long as it stays closed. */
export const pageLoads = (page: HTMLElement) => [...page.querySelectorAll(BUSY)].some((part) =>
  !part.closest("[data-conversation-dock-state='rest'] [data-conversation-pane]"));
export const pageEnters = (page: HTMLElement) => page.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"
  && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)));
