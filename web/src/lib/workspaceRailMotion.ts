import { tick } from "svelte";
import { refreshWorkspaceRailSignals, stabilizeWorkspaceRail, type WorkspaceRail } from "./workspaceRail";
import type { ViewWindow } from "./navigation/contracts";
import { blend, hold, isMoving, move, release } from "./motion/engine";
import { MAKE_ROOM_MS, TIMINGS, type TimingName } from "./motion/timings";

/** Rendered structure travels together, including independently discovered messages. */
export type WorkspaceRailPresentation = {
  rail: WorkspaceRail;
  /** Whether Settled is open in the sidebar's bottom card, so its rows are in the rail. */
  settledOpen: boolean;
  /** Metadata travels with its rows through hover freeze and the structural queue. */
  scrollPublication?: { publicationId: number | null; windows: readonly ViewWindow[] };
};

type MotionSurface = { background: string; surrounding: string };
type Part = { surface: MotionSurface; node: HTMLElement; rect: DOMRect; color: string; mark: string[] | null; parent: string | null };
function snapshot(root: HTMLElement | null): Map<string, Part> {
  if (!root || typeof document === "undefined") return new Map();
  // Resolve the complete batch before motion classes alter any ancestor surface.
  // Canvas composites transparent CSS colors over their real ancestor backgrounds.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const backgrounds = new Map<HTMLElement, string>();
  // Rows share a few colours. A canvas read is slow, so each pair of colours is mixed once.
  const mixed = new Map<string, string>();
  function background(node: HTMLElement | null): string {
    if (!node) return "rgb(255, 255, 255)";
    const cached = backgrounds.get(node);
    if (cached) return cached;
    const behind = background(node.parentElement);
    const own = getComputedStyle(node).backgroundColor;
    const pair = `${behind} ${own}`;
    let color = mixed.get(pair);
    if (color === undefined) {
      context.fillStyle = behind;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = own;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      mixed.set(pair, (color = `rgb(${r}, ${g}, ${b})`));
    }
    backgrounds.set(node, color);
    return color;
  }
  return new Map(Array.from(root?.querySelectorAll<HTMLElement>("[data-rail-motion]") ?? []).map((node) => {
    const mark = node.dataset.railMotion?.startsWith("row:") ? node.querySelector<HTMLElement>(".stage-mark--current-running") : null;
    const style = mark && getComputedStyle(mark);
    return [node.dataset.railMotion!, { node, surface: { background: background(node), surrounding: background(node.parentElement) }, rect: node.getBoundingClientRect(), color: getComputedStyle(node).color,
      mark: style ? [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor] : null,
      parent: node.parentElement?.closest<HTMLElement>("[data-rail-motion]")?.dataset.railMotion ?? null }];
  }));
}

/** Everything a presentation draws that can move or recolour a part: the cards, and each row's
 *  place, words and mark. */
function drawnParts({ rail, settledOpen }: WorkspaceRailPresentation): string {
  const rows = (groups: WorkspaceRail["chiefGroups"]) => groups.map((group) => [group.key, group.cards.map((card) =>
    [card.id, card.title, card.group, card.conversation_signal?.working, card.conversation_signal?.message_for_owner])]);
  return JSON.stringify([rows(rail.chiefGroups), rail.items.map((item) => [item.id, item.title, rows(item.groups)]),
    settledOpen && rail.settledItems.map((item) => [item.id, item.title])]);
}

/** Defer structure during motion or hover; conversation facts stay live during hover. */
export function createRailMotionController(root: () => HTMLElement | null,
  read: () => WorkspaceRailPresentation, apply: (presentation: WorkspaceRailPresentation) => void,
  flushPageRestoration: () => void = () => {},
  capturePageRestoration: () => void = () => {}) {
  let pending: WorkspaceRailPresentation | null = null;
  let frozen = false;
  // Hover holds structure still.
  const holding = () => frozen;
  let busy = false;
  let disposed = false;
  const present = (value: WorkspaceRailPresentation) => apply(value);
  function markBusy() {
    if (busy) root()?.setAttribute("data-rail-motion-busy", "");
    else root()?.removeAttribute("data-rail-motion-busy");
  }
  let surfaces = new Map<HTMLElement, MotionSurface>();
  function measure() {
    const parts = snapshot(root());
    surfaces = new Map([...parts.values()].map((part) => [part.node, part.surface]));
    return parts;
  }
  /** Move one rail part, from where it is now. While it moves it paints the surface it
   *  had, so a row that travels between cards does not take on the colour of the card it
   *  crosses. */
  const railMoves = new Map<HTMLElement, number>();
  function moveRailPart(node: HTMLElement, to: Parameters<typeof move>[1], name: TimingName, options: Parameters<typeof move>[3] = {}, travelling = false): Promise<void> {
    const surface = surfaces.get(node);
    if (surface) {
      node.style.setProperty("--rail-motion-background", surface.background);
      node.style.setProperty("--rail-motion-surrounding", surface.surrounding);
    }
    node.classList.add("rail-moving");
    const travellingCard = travelling ? node.closest<HTMLElement>(".manager-card") : null;
    if (travelling) { node.classList.add("rail-travelling"); travellingCard?.classList.add("rail-travelling-card"); }
    const turn = (railMoves.get(node) ?? 0) + 1;
    railMoves.set(node, turn);
    return move(node, to, name, options).finished.then(() => {
      if (railMoves.get(node) !== turn) return;
      railMoves.delete(node);
      node.classList.remove("rail-moving", "rail-travelling");
      node.style.removeProperty("--rail-motion-background");
      node.style.removeProperty("--rail-motion-surrounding");
      if (travellingCard && !travellingCard.querySelector(".rail-travelling")) travellingCard.classList.remove("rail-travelling-card");
    });
  }
  /** A new change never waits for the last one to end. Rows that leave fade first, while the
   *  old space still exists. Then everything still moving is measured where it is, the new
   *  structure is laid out, and each part moves on from where it stood. */
  async function drain(): Promise<void> {
    if (busy || holding() || disposed || !pending) return;
    busy = true;
    let next = {...pending, rail: stabilizeWorkspaceRail(pending.rail, read().rail)}; pending = null;
    // A page change brings the same list again. Nothing moves then, so nothing is measured.
    if (drawnParts(next) === drawnParts(read())) {
      capturePageRestoration();
      present(next);
      await tick();
      if (disposed) return;
      flushPageRestoration();
      busy = false;
      void drain();
      return;
    }
    markBusy();
    const beforeExit = measure();
    const remaining = new Set<string>(["card:chief", "settled-section", ...next.rail.items.map((item) => `card:${item.id}`)]);
    for (const groups of [next.rail.chiefGroups, ...next.rail.items.map((item) => item.groups)])
      for (const group of groups) for (const ticket of group.cards) remaining.add(`row:${ticket.id}`);
    if (next.settledOpen) for (const item of next.rail.settledItems) remaining.add(`settled:${item.id}`);
    const exits = [...beforeExit].filter(([key]) => !remaining.has(key));
    for (const [, part] of exits) void moveRailPart(part.node, { opacity: 0 }, "state", { hold: true });
    // Leaving rows have their beat. Either way a pointer that arrives now is honoured below.
    if (exits.length) await new Promise((done) => setTimeout(done, TIMINGS.state.duration * 1000));
    else await Promise.resolve();
    if (disposed) return;
    // A pointer can arrive during an exit: the leaving rows come back, and the structure waits.
    if (holding()) {
      for (const [, part] of exits) void moveRailPart(part.node, { opacity: 1 }, "state");
      pending ??= next;
      present(signalsOnly(pending));
      busy = false;
      markBusy();
      return;
    }
    // New input can supersede the destination during the exits.
    const newest = pending as WorkspaceRailPresentation | null;
    if (newest) { next = {...newest, rail:stabilizeWorkspaceRail(newest.rail, read().rail)}; pending = null; }
    // Where everything is on screen now, moves included; then the same nodes without their moves.
    const first = measure();
    for (const part of first.values()) {
      hold(part.node);
      const slot = part.node.parentElement;
      if (slot?.classList.contains("manager-card-slot")) slot.style.removeProperty("height");
    }
    capturePageRestoration();
    present(next);
    await tick();
    if (disposed) return;
    flushPageRestoration();
    const last = measure();
    // A part that left is gone from the page: end its move, so nothing keeps it or its card's mark.
    for (const part of first.values()) if (!part.node.isConnected) release(part.node);
    // The list holds every active Ticket, and most rows are out of sight. Those take their new
    // place at once: a movement for each of them would hold up the page for nothing.
    const frame = root()?.getBoundingClientRect();
    const inSight = ({ rect }: Part) => !frame || (rect.top + rect.height > frame.top && rect.top < frame.top + frame.height);
    const isRow = (key: string) => key.startsWith("row:") || key.startsWith("settled:");
    for (const [key, part] of last) {
      if (key === "settled-section") continue;
      const old = first.get(key);
      if (!inSight(part) && !(old && inSight(old)) && !isMoving(part.node)) continue;
      if (!old) {
        void moveRailPart(part.node, { opacity: 1, y: 0 }, "move", { from: { opacity: 0, y: -4 }, delay: isRow(key) ? MAKE_ROOM_MS : 0 });
        continue;
      }
      const oldParent = part.parent ? first.get(part.parent) : null;
      const newParent = part.parent ? last.get(part.parent) : null;
      const parentY = oldParent && newParent ? oldParent.rect.top - newParent.rect.top : 0;
      const parentX = oldParent && newParent ? oldParent.rect.left - newParent.rect.left : 0;
      const y = old.rect.top - part.rect.top - parentY;
      const x = old.rect.left - part.rect.left - parentX;
      const travelling = key.startsWith("row:") && old.node.parentElement !== part.node.parentElement;
      const to: Parameters<typeof move>[1] = {};
      if (Math.abs(y) > .5 || Math.abs(x) > .5 || isMoving(part.node)) Object.assign(to, { x: 0, y: 0, opacity: 1 });
      if (key.startsWith("card:") && old.node === part.node && (Math.abs(old.rect.height - part.rect.height) > .5 || isMoving(part.node))) {
        const slot = part.node.parentElement;
        if (slot?.classList.contains("manager-card-slot")) slot.style.height = `${part.rect.height}px`;
        to.height = part.rect.height;
      }
      if (Object.keys(to).length) {
        const options = { from: { x, y, height: old.rect.height } };
        // Cards and their rows move on the same timing, so a row keeps its place in its card.
        void moveRailPart(part.node, to, "move", options, travelling).then(() => {
          const slot = part.node.parentElement;
          if (!railMoves.has(part.node) && slot?.classList.contains("manager-card-slot")) slot.style.removeProperty("height");
        });
      }
      if (key.startsWith("row:") && old.color !== part.color) blend(part.node, [{ color: old.color }, { color: part.color }], "move");
      if (old.mark && part.mark && old.mark.join() !== part.mark.join()) {
        const mark = part.node.querySelector<HTMLElement>(".stage-mark--current-running");
        const colors = (value: string[]) => ({ borderTopColor:value[0], borderRightColor:value[1], borderBottomColor:value[2], borderLeftColor:value[3] });
        if (mark) blend(mark, [colors(old.mark), colors(part.mark)], "move");
      }
    }
    busy = false;
    markBusy();
    void drain();
  }
  function signalsOnly(next: WorkspaceRailPresentation): WorkspaceRailPresentation {
    const current = read();
    return {...current, rail:refreshWorkspaceRailSignals(current.rail, next.rail)};
  }

  return {
    update(next: WorkspaceRailPresentation) {
      if (disposed) return;
      pending = next;
      if (holding()) present(signalsOnly(next));
      void drain();
    },
    freeze(value: boolean) {
      frozen = value;
      if (holding() && pending && !disposed) present(signalsOnly(pending));
      if (!holding()) void drain();
    },
    dispose() { root()?.removeAttribute("data-rail-motion-busy"); disposed = true; pending = null; surfaces.clear(); }
  };
}
