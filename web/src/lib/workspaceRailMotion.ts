import { tick } from "svelte";
import { refreshWorkspaceRailSignals, stabilizeWorkspaceRail, type WorkspaceRail } from "./workspaceRail";
import type { ViewWindow } from "./navigation/contracts";
import { blend, hold, isMoving, move, release } from "./motion/engine";
import { MAKE_ROOM_MS, TIMINGS, type TimingName } from "./motion/timings";

export type WorkspaceRailPresentation = {
  rail: WorkspaceRail;
  settledOpen: boolean;
  scrollPublication?: { publicationId: number | null; windows: readonly ViewWindow[] };
};

type MotionSurface = { background: string; surrounding: string };
type Part = { surface: () => MotionSurface; node: HTMLElement; rect: DOMRect; color: string; mark: string[] | null; parent: string | null };
let sharedSurfaceCanvas: HTMLCanvasElement | null = null;
let sharedSurfaceContext: CanvasRenderingContext2D | null = null;
function surfaceContext(): CanvasRenderingContext2D | null {
  if (sharedSurfaceContext) return sharedSurfaceContext;
  if (typeof document === "undefined") return null;
  sharedSurfaceCanvas = document.createElement("canvas");
  sharedSurfaceCanvas.width = sharedSurfaceCanvas.height = 1;
  sharedSurfaceContext = sharedSurfaceCanvas.getContext("2d", { willReadFrequently: true });
  return sharedSurfaceContext;
}
function snapshot(root: HTMLElement | null): Map<string, Part> {
  if (!root || typeof document === "undefined") return new Map();
  // Resolve surfaces lazily only for nodes that actually animate, reusing one 1x1 canvas.
  const backgrounds = new Map<HTMLElement, string>();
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
      const context = surfaceContext();
      if (!context) return behind;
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
    let resolvedSurface: MotionSurface | null = null;
    const surface = (): MotionSurface => (resolvedSurface ??= { background: background(node), surrounding: background(node.parentElement) });
    return [node.dataset.railMotion!, { node, surface, rect: node.getBoundingClientRect(), color: getComputedStyle(node).color,
      mark: style ? [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor] : null,
      parent: node.parentElement?.closest<HTMLElement>("[data-rail-motion]")?.dataset.railMotion ?? null }];
  }));
}

/** Everything that can move or recolour a part. A field that is missing here changes without its motion. */
function drawnParts({ rail, settledOpen }: WorkspaceRailPresentation): string {
  const rows = (groups: WorkspaceRail["chiefGroups"]) => groups.map((group) => [group.key, group.cards.map((card) =>
    [card.id, card.title, card.group, card.conversation_signal?.working, card.conversation_signal?.message_for_owner])]);
  return JSON.stringify([rows(rail.chiefGroups), rail.items.map((item) => [item.id, item.title, rows(item.groups)]),
    settledOpen && rail.settledItems.map((item) => [item.id, item.title])]);
}

/** Another part of a long list is not a move of its rows. */
const listStarts = ({ scrollPublication }: WorkspaceRailPresentation) =>
  scrollPublication?.windows.flatMap(({ request }) => request.section === "rail_parents" || request.section === "settled" ? [`${request.section}:${request.start ?? 0}`] : []).join();

export function createRailMotionController(root: () => HTMLElement | null,
  read: () => WorkspaceRailPresentation, apply: (presentation: WorkspaceRailPresentation) => void,
  flushPageRestoration: () => void = () => {},
  capturePageRestoration: () => void = () => {}) {
  let pending: WorkspaceRailPresentation | null = null;
  let frozen = false;
  let paging = false;
  const holding = () => frozen;
  let busy = false;
  let disposed = false;
  const present = (value: WorkspaceRailPresentation) => apply(value);
  function markBusy() {
    if (busy) root()?.setAttribute("data-rail-motion-busy", "");
    else root()?.removeAttribute("data-rail-motion-busy");
  }
  let surfaces = new Map<HTMLElement, () => MotionSurface>();
  function measure() {
    const parts = snapshot(root());
    surfaces = new Map([...parts.values()].map((part) => [part.node, part.surface]));
    return parts;
  }
  const railMoves = new Map<HTMLElement, number>();
  function moveRailPart(node: HTMLElement, to: Parameters<typeof move>[1], name: TimingName, options: Parameters<typeof move>[3] = {}, travelling = false): Promise<void> {
    const surface = surfaces.get(node)?.();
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
  async function drain(): Promise<void> {
    if (busy || holding() || disposed || !pending) return;
    busy = true;
    let next = {...pending, rail: stabilizeWorkspaceRail(pending.rail, read().rail)}; pending = null;
    // A page change brings the same list again, and a measurement forces a layout of every row.
    if (drawnParts(next) === drawnParts(read()) || (next.settledOpen === read().settledOpen && listStarts(next) !== listStarts(read()))) {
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
    // Resolve the complete batch before motion classes alter any ancestor surface.
    for (const [, part] of exits) part.surface();
    for (const [, part] of exits) void moveRailPart(part.node, { opacity: 0 }, "state", { hold: true });
    if (exits.length) await new Promise((done) => setTimeout(done, TIMINGS.state.duration * 1000));
    else await Promise.resolve();
    if (disposed) return;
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
    const first = exits.length === 0 && !newest ? beforeExit : measure();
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
    for (const part of first.values()) if (!part.node.isConnected) release(part.node);
    // A movement for each row out of sight holds up the page.
    const frame = root()?.getBoundingClientRect();
    const inSight = ({ rect }: Part) => !frame || (rect.top + rect.height > frame.top && rect.top < frame.top + frame.height);
    const isRow = (key: string) => key.startsWith("row:") || key.startsWith("settled:");
    const plannedMoves: Array<{
      node: HTMLElement;
      to: Parameters<typeof move>[1];
      options: Parameters<typeof move>[3];
      travelling: boolean;
      slotHeight?: { slot: HTMLElement; height: string };
      clearSlotOnDone?: boolean;
    }> = [];
    for (const [key, part] of last) {
      if (key === "settled-section") continue;
      const old = first.get(key);
      if (!inSight(part) && !(old && inSight(old)) && !isMoving(part.node)) continue;
      if (!old) {
        plannedMoves.push({ node: part.node, to: { opacity: 1, y: 0 }, options: { from: { opacity: 0, y: -4 }, delay: isRow(key) ? MAKE_ROOM_MS : 0 }, travelling: false });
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
      let slotHeight: { slot: HTMLElement; height: string } | undefined;
      if (key.startsWith("card:") && old.node === part.node && (Math.abs(old.rect.height - part.rect.height) > .5 || isMoving(part.node))) {
        const slot = part.node.parentElement;
        if (slot?.classList.contains("manager-card-slot")) slotHeight = { slot, height: `${part.rect.height}px` };
        to.height = part.rect.height;
      }
      if (Object.keys(to).length) {
        plannedMoves.push({ node: part.node, to, options: { from: { x, y, height: old.rect.height } }, travelling, slotHeight, clearSlotOnDone: true });
      }
      if (key.startsWith("row:") && old.color !== part.color) blend(part.node, [{ color: old.color }, { color: part.color }], "move");
      if (old.mark && part.mark && old.mark.join() !== part.mark.join()) {
        const mark = part.node.querySelector<HTMLElement>(".stage-mark--current-running");
        const colors = (value: string[]) => ({ borderTopColor:value[0], borderRightColor:value[1], borderBottomColor:value[2], borderLeftColor:value[3] });
        if (mark) blend(mark, [colors(old.mark), colors(part.mark)], "move");
      }
    }
    // Resolve the complete batch before motion classes alter any ancestor surface.
    for (const item of plannedMoves) surfaces.get(item.node)?.();
    for (const item of plannedMoves) {
      if (item.slotHeight) item.slotHeight.slot.style.height = item.slotHeight.height;
      const moving = moveRailPart(item.node, item.to, "move", item.options, item.travelling);
      if (item.clearSlotOnDone) {
        void moving.then(() => {
          const slot = item.node.parentElement;
          if (!railMoves.has(item.node) && slot?.classList.contains("manager-card-slot")) slot.style.removeProperty("height");
        });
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
      if (holding()) {
        const held = signalsOnly(next);
        // Edge scrolling can load another window. Retain the groups in the overlap,
        // and leave the full update pending until the Manager lands.
        if (paging && listStarts(next) !== listStarts(held)) {
          const previous = new Map(held.rail.items.map(item => [item.id, item]));
          held.rail.items = next.rail.items.map(item => previous.get(item.id) ?? item);
          held.scrollPublication = next.scrollPublication;
          capturePageRestoration();
          present(held);
          void tick().then(() => { if (!disposed) flushPageRestoration(); });
        } else present(held);
      }
      void drain();
    },
    freeze(value: boolean, allowPaging = false) {
      paging = allowPaging;
      frozen = value;
      if (holding() && pending && !disposed) present(signalsOnly(pending));
      if (!holding()) void drain();
    },
    dispose() { root()?.removeAttribute("data-rail-motion-busy"); disposed = true; pending = null; surfaces.clear(); }
  };
}
