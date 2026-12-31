import { hold, isMoving, move, release } from "../motion/engine";

const marginOf = (node: Element): number => parseFloat(getComputedStyle(node).marginLeft) || 0;

export function createSidebarMotion(shell: () => HTMLElement | null, page: () => HTMLElement | null) {
  let from: number | null = null;
  let moves = 0;
  const cover = (covered: boolean) => shell()?.querySelector(".workspace-rail")?.toggleAttribute("data-covered", covered);
  return {
    before(): void {
      const pageNode = page();
      from = pageNode && marginOf(pageNode);
    },
    after(animate: boolean, hidden: boolean): void {
      const pageNode = page();
      const cardNode = shell()?.querySelector<HTMLElement>("[data-stage-top-card]") ?? null;
      if (!pageNode || !cardNode) return;
      const current = ++moves;
      if (!hidden) cover(false);
      if (!animate || from === null) {
        release(pageNode);
        release(cardNode);
        cover(hidden);
        return;
      }
      hold(pageNode);
      hold(cardNode);
      const margin = marginOf(pageNode);
      const gap = parseFloat(getComputedStyle(pageNode).marginRight) || 0;
      // The card ends one gap before the page, so its width follows the page's margin.
      const whole = hidden ? -margin - gap : cardNode.getBoundingClientRect().width;
      const { finished } = move(pageNode, { marginLeft: margin }, "move", isMoving(pageNode) ? {} : { from: { marginLeft: from } });
      move(cardNode, { width: whole + margin }, "move", isMoving(cardNode) ? {} : { from: { width: whole + from } });
      if (hidden) void finished.then(() => { if (current === moves) cover(true); });
    },
  };
}
