import { hold, isMoving, move, release } from "../motion/engine";
import { sidebarFeel } from "./sidebarFeel.svelte";

const PULL_PX = 14;
const marginOf = (node: Element): number => parseFloat(getComputedStyle(node).marginLeft) || 0;

export function createSidebarMotion(shell: () => HTMLElement | null, page: () => HTMLElement | null) {
  let from: { margin: number; width: number } | null = null;
  let pulled = false;
  const parts = () => {
    const pageNode = page();
    const cardNode = shell()?.querySelector<HTMLElement>("[data-stage-top-card]") ?? null;
    return pageNode && cardNode ? { pageNode, cardNode } : null;
  };
  /** Where both rest. The card ends one gap before the page, so its width follows the page's margin. */
  const resting = ({ pageNode, cardNode }: { pageNode: HTMLElement; cardNode: HTMLElement }, hidden: boolean) => {
    const margin = marginOf(pageNode);
    const gap = parseFloat(getComputedStyle(pageNode).marginRight) || 0;
    return { margin, whole: hidden ? -margin - gap : cardNode.getBoundingClientRect().width };
  };
  /** The page covers the sidebar, so its rows need no drawing. */
  const away = (on: boolean) => shell()?.querySelector(".workspace-rail")?.toggleAttribute("data-sidebar-away", on && sidebarFeel.current !== "now");
  let turns = 0;
  return {
    before(): void {
      const found = parts();
      from = found ? { margin: marginOf(found.pageNode), width: found.cardNode.getBoundingClientRect().width } : null;
    },
    after(animate: boolean, hidden: boolean): void {
      const found = parts();
      if (!found) return;
      const { pageNode, cardNode } = found;
      pulled = false;
      const turn = ++turns;
      if (!hidden) away(false);
      if (!animate || !from) {
        away(hidden);
        release(pageNode);
        release(cardNode);
        return;
      }
      hold(pageNode);
      hold(cardNode);
      if (sidebarFeel.current === "now") {
        const margin = marginOf(pageNode);
        const width = cardNode.getBoundingClientRect().width;
        move(pageNode, { marginLeft: margin }, "move", isMoving(pageNode) ? {} : { from: { marginLeft: from.margin } });
        move(cardNode, { width }, "move", isMoving(cardNode) ? {} : { from: { width: from.width } });
        return;
      }
      const { margin, whole } = resting(found, hidden);
      const going = move(pageNode, { marginLeft: margin }, "move", isMoving(pageNode) ? {} : { from: { marginLeft: from.margin } });
      if (hidden) void going.finished.then(() => { if (turn === turns) away(true); });
      move(cardNode, { width: whole + margin }, "move", isMoving(cardNode) ? {} : { from: { width: whole + from.margin } });
    },
    /** The press draws the page a little to where it will go. Without a click it goes back. */
    pull(on: boolean, hidden: boolean): void {
      const found = parts();
      if (!found || on === pulled) return;
      pulled = on;
      const { pageNode, cardNode } = found;
      const turn = ++turns;
      if (on) away(false);
      const start = marginOf(pageNode);
      hold(pageNode);
      hold(cardNode);
      const { margin, whole } = resting(found, hidden);
      const target = on ? margin + (hidden ? PULL_PX : -PULL_PX) : margin;
      const going = move(pageNode, { marginLeft: target }, "state", { hold: on, ...(isMoving(pageNode) ? {} : { from: { marginLeft: start } }) });
      move(cardNode, { width: whole + target }, "state", { hold: on, ...(isMoving(cardNode) ? {} : { from: { width: whole + start } }) });
      if (!on && hidden) void going.finished.then(() => { if (turn === turns) away(true); });
    },
  };
}
