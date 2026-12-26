import { hold, isMoving, move, release } from "../motion/engine";

export function createSidebarMotion(shell: () => HTMLElement | null, page: () => HTMLElement | null) {
  let from: { margin: number; width: number } | null = null;
  const parts = () => {
    const pageNode = page();
    const cardNode = shell()?.querySelector<HTMLElement>("[data-stage-top-card]") ?? null;
    return pageNode && cardNode ? { pageNode, cardNode } : null;
  };
  return {
    before(): void {
      const found = parts();
      from = found ? { margin: parseFloat(getComputedStyle(found.pageNode).marginLeft) || 0, width: found.cardNode.getBoundingClientRect().width } : null;
    },
    after(animate: boolean): void {
      const found = parts();
      if (!found) return;
      const { pageNode, cardNode } = found;
      if (!animate || !from) {
        release(pageNode);
        release(cardNode);
        return;
      }
      hold(pageNode);
      hold(cardNode);
      const margin = parseFloat(getComputedStyle(pageNode).marginLeft) || 0;
      const width = cardNode.getBoundingClientRect().width;
      move(pageNode, { marginLeft: margin }, "move", isMoving(pageNode) ? {} : { from: { marginLeft: from.margin } });
      move(cardNode, { width }, "move", isMoving(cardNode) ? {} : { from: { width: from.width } });
    },
  };
}
