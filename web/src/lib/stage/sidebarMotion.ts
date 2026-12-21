import { hold, isMoving, move, release } from "../motion/engine";

/** The sidebar going away and coming back. The page's left margin and the top card's width move
 *  on the engine's move timing, so a sidebar turned around halfway goes back from where it stands,
 *  with no held frame. The sidebar itself stays whole and still under the page.
 *
 *  `before` runs before the DOM takes the new state and `after` once it has: the first notes where
 *  the page and the card stand, the second moves them to where CSS now puts them. While they move,
 *  the shell wears `data-sidebar-moving`, which takes the card's own width transition away. */
export function createSidebarMotion(shell: () => HTMLElement | null, page: () => HTMLElement | null) {
  let from: { margin: number; width: number } | null = null;
  let turn = 0;
  const parts = () => {
    const shellNode = shell();
    const pageNode = page();
    const cardNode = shellNode?.querySelector<HTMLElement>("[data-stage-top-card]") ?? null;
    return shellNode && pageNode && cardNode ? { shellNode, pageNode, cardNode } : null;
  };
  return {
    before(): void {
      const found = parts();
      from = found ? { margin: parseFloat(getComputedStyle(found.pageNode).marginLeft) || 0, width: found.cardNode.getBoundingClientRect().width } : null;
      found?.shellNode.setAttribute("data-sidebar-moving", "");
    },
    after(animate: boolean): void {
      const found = parts();
      if (!found) return;
      const { shellNode, pageNode, cardNode } = found;
      const current = (turn += 1);
      if (!animate || !from) {
        release(pageNode);
        release(cardNode);
        shellNode.removeAttribute("data-sidebar-moving");
        return;
      }
      // Measure where CSS now puts them without the moves in flight, which keep their place.
      hold(pageNode);
      hold(cardNode);
      const margin = parseFloat(getComputedStyle(pageNode).marginLeft) || 0;
      const width = cardNode.getBoundingClientRect().width;
      const moves = [
        move(pageNode, { marginLeft: margin }, "move", isMoving(pageNode) ? {} : { from: { marginLeft: from.margin } }),
        move(cardNode, { width }, "move", isMoving(cardNode) ? {} : { from: { width: from.width } }),
      ];
      void Promise.all(moves.map((moving) => moving.finished)).then(() => {
        if (turn === current) shellNode.removeAttribute("data-sidebar-moving");
      });
    },
  };
}
