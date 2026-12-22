import { move } from "../motion/engine";
import { partAt, type Side, type StageProposal } from "./proposalEdits";
import { canAdd, type PartKind } from "./proposalShapes";

/* A person takes a part, or a new shape, and puts it down on the card. A copy goes with the
   pointer, and a line shows the place. */

/** A part goes beside another one only after the pointer moved this far to the side. */
const SIDE_MOVE_PX = 56;
/** On touch, a hold this long picks the part up. Before it, a swipe scrolls. */
const HOLD_MS = 350;
const START_PX = 6;
const SWIPE_PX = 8;
const EDGE_STEP_PX = 9;
/** The outer part of a row where a part lands beside the row. */
const OUTER_FIFTH = 0.2;
/** How far a part inside an item can be from the pointer. */
const REACH_PX = 240;

type Aim = { into: string; target: string; side: Side; box: DOMRect; upright: boolean };
export type DragHost = {
  card: () => HTMLElement | null;
  /** Where the bar with the shapes begins. */
  floor: () => number;
  proposal: () => StageProposal;
  /** The part is in the hand, or nothing is. */
  lifted: (path: string | null) => void;
  dropped: (at: Aim | null, x: number) => string | null;
  landed: (path: string) => void;
};

const gapTo = (box: DOMRect, x: number, y: number): number =>
  Math.max(box.top - y, y - box.bottom, 0) * 3 + Math.max(box.left - x, x - box.right, 0);
const nearest = (nodes: HTMLElement[], x: number, y: number) =>
  nodes.map((node) => ({ node, box: node.getBoundingClientRect() })).sort((one, other) => gapTo(one.box, x, y) - gapTo(other.box, x, y))[0];
const pathOf = (node: HTMLElement): string => node.dataset.path!;
const isFactKind = (kind: PartKind | undefined): boolean => kind === "number" || kind === "choice";
const partsIn = (box: Element): HTMLElement[] => Array.from(box.querySelectorAll<HTMLElement>("[data-path]"));

/** A place between the parts of one item. */
function aimInside(item: HTMLElement, path: string, isFact: boolean, x: number, y: number): Aim | null {
  const others = partsIn(item).filter((node) => pathOf(node) !== path);
  const near = nearest(others, x, y);
  if (!near || gapTo(near.box, x, y) > REACH_PX) return null;
  const [into, target] = pathOf(near.node).split(".") as [string, string];
  const facts = near.node.closest<HTMLElement>(".sp-facts");
  if (facts && !isFact) {
    const box = facts.getBoundingClientRect(), isAbove = y < box.top + box.height / 2;
    const row = partsIn(facts).filter((node) => pathOf(node) !== path);
    return { into, target: pathOf(row.at(isAbove ? 0 : -1)!).split(".")[1]!, side: isAbove ? "before" : "after", box, upright: false };
  }
  const { box } = near, upright = facts !== null;
  const isFirst = upright ? x < box.left + box.width / 2 : y < box.top + box.height / 2;
  return { into, target, side: isFirst ? "before" : "after", box, upright };
}

/** A place on the card. */
function aimOn(card: HTMLElement, proposal: StageProposal, path: string, kind: PartKind | undefined, movedAside: boolean, x: number, y: number): Aim | null {
  const near = nearest(partsIn(card).filter((node) => !pathOf(node).includes(".") && pathOf(node) !== path), x, y);
  if (!near) return null;
  const target = pathOf(near.node), { box } = near;
  const root = card.querySelector(".sp-box > .sp-card")!;
  let row = near.node;
  while (row.parentElement !== root) row = row.parentElement!;
  const rowBox = row.getBoundingClientRect();
  const at = (more: Partial<Aim>): Aim => ({ into: "", target, side: "after", box, upright: false, ...more });
  if (row.classList.contains("sp-facts")) {
    if (isFactKind(kind)) return at({ upright: true, side: x < box.left + box.width / 2 ? "before" : "after" });
    const isAbove = y < rowBox.top + rowBox.height / 2;
    const others = partsIn(row).filter((node) => pathOf(node) !== path);
    return at({ target: pathOf(others.at(isAbove ? 0 : -1)!), side: isAbove ? "before" : "after", box: rowBox });
  }
  const isNested = row.matches(".sp-columns, .sp-fold");
  const isWide = (name: string): boolean => {
    const part = partAt(proposal, name);
    return part?.kind === "items" || (part?.kind === "table" && part.columns.length > 2);
  };
  const edge = rowBox.width * OUTER_FIFTH;
  if (movedAside && !isNested && kind !== "items" && !isWide(target) && !isWide(path) && y > box.top && y < box.bottom
    && (x < rowBox.left + edge || x > rowBox.right - edge))
    return at({ upright: true, side: x < rowBox.left + rowBox.width / 2 ? "left" : "right", box: rowBox });
  return at({ side: y < box.top + box.height / 2 ? "before" : "after", box: isNested ? box : rowBox });
}

function scrollerOf(node: HTMLElement): HTMLElement {
  for (let at = node.parentElement; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return document.documentElement;
}

/** Follows one press. `source` is the part, or the shape with its `kind`. */
export function startPartDrag(event: PointerEvent, source: HTMLElement, host: DragHost, shape?: PartKind): void {
  const card = host.card();
  const isTouch = event.pointerType === "touch";
  if (event.button !== 0 || !card || (shape && isTouch)) return;
  const path = shape ? "" : pathOf(source);
  const kind = shape ?? partAt(host.proposal(), path)?.kind;
  const item = path.includes(".") ? source.closest<HTMLElement>(".sp-item") : null;
  const startX = event.clientX, startY = event.clientY;
  const from = source.getBoundingClientRect();
  const grip = { x: startX - from.left, y: Math.min(startY - from.top, 150) };
  const scroller = scrollerOf(card);
  let x = startX, y = startY, on = false, isOver = false, mayScroll = false;
  let at: Aim | null = null;
  let hand: HTMLElement | null = null, line: HTMLElement | null = null;
  let place = { x: 0, y: 0 };

  function lift(): void {
    on = true;
    document.body.dataset.partDrag = "";
    line = document.createElement("div");
    line.className = "part-line";
    hand = document.createElement("div");
    hand.className = "part-hand";
    if (shape) hand.append(source.querySelector("svg")!.cloneNode(true));
    else {
      // The look of a part comes from the card around it.
      const paper = document.createElement("div"), sheet = document.createElement("div");
      paper.className = "sp-box";
      sheet.className = "sp-card";
      sheet.append(source.cloneNode(true));
      paper.append(sheet);
      hand.append(paper);
      hand.style.width = `${Math.ceil(from.width) + 33}px`;
      host.lifted(path);
    }
    document.body.append(line, hand);
    move(hand, { opacity: 1 }, "state", { from: { opacity: 0 } });
    follow();
    requestAnimationFrame(scrollOn);
  }
  /** At the edge the page scrolls on. */
  function scrollOn(): void {
    if (!on) return;
    const view = scroller.getBoundingClientRect(), top = Math.max(0, view.top);
    const step = y > Math.min(host.floor(), view.bottom, window.innerHeight) - 20 ? EDGE_STEP_PX : y < top + 60 ? -EDGE_STEP_PX : 0;
    mayScroll ||= !step || (!shape && (y - startY) * Math.sign(step) > 24);
    if (step && mayScroll) {
      const was = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop !== was) follow();
    }
    requestAnimationFrame(scrollOn);
  }
  function follow(): void {
    if (!hand || !line || !card) return;
    place = shape ? { x: x - 39, y: y + 16 } : { x: x - grip.x - 16, y: y - grip.y - 14 - (isTouch ? 18 : 0) };
    hand.style.transform = `translate(${place.x}px, ${place.y}px)`;
    const paper = card.getBoundingClientRect(), floor = host.floor();
    isOver = y < floor && x > paper.left - 50 && x < paper.right + 50 && y > paper.top - 50 && y < paper.bottom + 30;
    const under = shape && canAdd(host.proposal(), shape, "items") ? document.elementFromPoint(x, y)?.closest<HTMLElement>(".sp-item") : null;
    if (!isOver || !host.proposal().structure) at = null;
    else if (item) at = aimInside(item, path, isFactKind(kind), x, y);
    else if (under && card.contains(under)) at = aimInside(under, "", isFactKind(kind), x, y);
    else at = aimOn(card, host.proposal(), path, kind, shape !== undefined || Math.abs(x - startX) > SIDE_MOVE_PX, x, y);
    const near = at?.into ? { above: 9, below: 6 } : { above: 15, below: 12 };
    const top = at && Math.max(paper.top + 4, at.side === "before" ? at.box.top - near.above : at.box.bottom + near.below);
    line.hidden = !at || (!at.upright && top! > floor);
    if (!at) return;
    const isLeft = at.side === "left" || at.side === "before";
    Object.assign(line.style, at.upright
      ? { width: "3px", height: `${Math.max(0, Math.min(at.box.height, floor - at.box.top))}px`, top: `${at.box.top}px`, left: `${isLeft ? at.box.left - 13 : at.box.right + 10}px` }
      : { width: `${at.box.width}px`, height: "3px", top: `${top}px`, left: `${at.box.left}px` });
  }

  function onMove(next: PointerEvent): void {
    if (next.pointerId !== event.pointerId) return;
    const far = Math.hypot(next.clientX - startX, next.clientY - startY);
    x = next.clientX;
    y = next.clientY;
    if (!on && isTouch) { if (far > SWIPE_PX) stop(); return; }
    if (!on && far < START_PX) return;
    if (!on) lift();
    follow();
  }
  function onUp(next: PointerEvent): void {
    if (next.pointerId !== event.pointerId) return;
    const wasOn = on, copy = hand;
    const aim = at;
    const lands = wasOn && (aim !== null || (shape !== undefined && isOver));
    stop(lands && !shape);
    if (!wasOn) return;
    // The browser sends the click of this press now, and it must not open the details.
    const eat = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", eat, { capture: true }));
    if (!lands) return;
    const made = host.dropped(aim, next.clientX);
    if (shape || !copy || made === null) { copy?.remove(); host.lifted(null); return; }
    const home = card && partsIn(card).find((node) => pathOf(node) === made)?.getBoundingClientRect();
    if (!home) { copy.remove(); host.lifted(null); return; }
    copy.style.transform = "";
    void move(copy, { x: home.left - 16, y: home.top - 14 }, "move", { from: place, hold: true }).finished.then(() => {
      copy.remove();
      // The person can hold the next part already.
      if (document.body.dataset.partDrag === undefined) host.lifted(null);
      host.landed(made);
    });
  }
  function stop(keepsHand = false): void {
    clearTimeout(hold);
    on = false;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    delete document.body.dataset.partDrag;
    line?.remove();
    if (keepsHand) return;
    if (hand) host.lifted(null);
    hand?.remove();
  }
  const onCancel = (next: PointerEvent) => { if (next.pointerId === event.pointerId) stop(); };
  const onKey = (key: KeyboardEvent) => { if (on && key.key === "Escape") { key.stopPropagation(); key.preventDefault(); stop(); } };
  const hold = isTouch ? setTimeout(() => { navigator.vibrate?.(10); lift(); }, HOLD_MS) : undefined;
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
}

/** While a part is in the hand, a touch does not scroll. The browser asks this only of a listener that is there before the touch. */
export function keepTouchStill(node: HTMLElement): () => void {
  const still = (event: TouchEvent) => { if (document.body.dataset.partDrag !== undefined) event.preventDefault(); };
  node.addEventListener("touchmove", still, { passive: false });
  return () => node.removeEventListener("touchmove", still);
}
