import { move, release } from "../motion/engine";
import { depth } from "../pageSwipe/logic/depth";
import type { PageCopy } from "../pageSwipe/pageCopies";
import { pageCover } from "../pageSwipe/pagePlace.svelte";
import { FADE_MS } from "../phone/config";
import type { Moved } from "../phone/drag";
import { lessMotion } from "../phone/sidebar";
import { blockScroll } from "../pageKit/blockScroll.svelte";
import { createArrival, keptPages } from "./arrival";
import type { PhoneMove, PhonePlace } from "./phoneHistory";

type Entry = Pick<PhonePlace, "n" | "hash">;

function ground(): PageCopy {
  const node = document.createElement("div");
  node.className = "phone-page-ground";
  return { node, placeScrolls: () => {} };
}

export function createPhonePages({ frame, page, layer, isPushed, copyStands }: {
  frame: HTMLElement; page: HTMLElement; layer: HTMLElement;
  isPushed: (place: PhonePlace) => boolean;
  copyStands: (hash: string) => boolean;
}) {
  const kept = keptPages(page, copyStands);
  const arrival = createArrival(page, uncover);
  let cover: PageCopy | null = null;
  let moving = false;
  let fade: Animation | null = null;
  let turn = 0;
  let dragTo: Entry | null = null;

  function still(node: HTMLElement): void {
    release(node);
    node.style.removeProperty("transform");
    node.style.removeProperty("opacity");
  }

  function originChanged(): void {
    window.dispatchEvent(new Event("page-swipe-origin"));
  }

  function rest(): void {
    moving = false;
    fade?.cancel();
    fade = null;
    frame.removeAttribute("data-phone-page-moves");
    for (const node of [...layer.children]) {
      if (node instanceof HTMLElement) still(node);
      if (node !== cover?.node) node.remove();
    }
    pageCover.up = cover !== null;
    if (cover) frame.dataset.pageSwipe = "over";
    else frame.removeAttribute("data-page-swipe");
    still(page);
    originChanged();
  }

  function uncover(): void {
    // The underlay must finish sliding even if the live page is ready.
    cover = null;
    if (!moving) rest();
  }

  function cancel(): void {
    turn++;
    dragTo = null;
    arrival.cancel();
    cover = null;
    rest();
  }

  function shadeOver(): HTMLElement {
    const shade = document.createElement("div");
    shade.className = "page-swipe-shade";
    return shade;
  }

  function slide(front: HTMLElement, under: HTMLElement | null, shade: HTMLElement, from: number, to: number, done = rest): void {
    const mine = turn;
    moving = true;
    frame.toggleAttribute("data-phone-page-moves", true);
    let motion: Promise<unknown>;
    if (lessMotion()) {
      still(front);
      if (under) still(under);
      shade.style.opacity = "0";
      fade = front.animate([{ opacity: 1 - from }, { opacity: 1 - to }], { duration: FADE_MS, fill: "forwards" });
      motion = fade.finished.catch(() => {});
    } else {
      const width = frame.clientWidth, a = depth(1 - from, width), b = depth(1 - to, width);
      motion = Promise.all([
        move(front, { x: b.front }, "move", { from: { x: a.front }, hold: true }).finished,
        under && move(under, { x: b.under }, "move", { from: { x: a.under }, hold: true }).finished,
        move(shade, { opacity: b.shade }, "move", { from: { opacity: a.shade }, hold: true }).finished,
      ]);
    }
    void motion.then(() => { if (mine === turn) done(); });
  }

  function pop(left: PageCopy, under: PageCopy, part: number, shade = shadeOver()): void {
    cover = under;
    pageCover.up = true;
    frame.dataset.pageSwipe = "over";
    layer.append(under.node, shade, left.node);
    under.placeScrolls();
    left.placeScrolls();
    slide(left.node, under.node, shade, part, 1);
  }

  function save(from: PhonePlace): PageCopy | null {
    if (moving || cover || arrival.pending || from.layer === "sidebar") return null;
    return kept.save(from.hash, from.n);
  }

  return {
    moved({ from, to, kind, slides, returns }: PhoneMove): void {
      const same = from.hash === to.hash;
      if (dragTo && dragTo.n === to.n && dragTo.hash === to.hash) {
        dragTo = null;
        const target = kept.get(to.hash, returns ? to.n : undefined);
        if (cover?.node.hasAttribute("data-page-copy") && target?.copy !== cover) cancel();
        arrival.start(target?.place ?? null);
        return;
      }
      if (dragTo) cancel();
      if (same && (from.layer === "sheet" || to.layer === "sheet" || from.layer === "sidebar")) return;
      if (to.layer === "sidebar") { save(from); return; }
      if (kind === "same" && same) return;
      // The page request already started the entrance of its initial conversation.
      if (same && to.layer === "conversation" && !returns && !slides) return;

      const left = save(from);
      cancel();
      if (!returns) kept.forget(to.n);
      if (from.layer === "file" && to.layer !== "conversation" || to.layer === "file" && from.layer !== "conversation"
        || !same && from.hash.split("?")[0] === to.hash.split("?")[0]) return;

      const target = returns ? kept.get(to.hash, to.n) : same || to.layer || blockScroll.request ? null : kept.get(to.hash);
      if (kind === "out") {
        const copy = returns ? target?.copy : null;
        if (left && slides) pop(left, copy ?? ground(), 0);
        else if (copy) {
          cover = copy;
          layer.append(copy.node);
          copy.placeScrolls();
          rest();
        }
      } else if (kind === "in" && slides && left && (to.layer === "conversation" || isPushed(to))) {
        const shade = shadeOver();
        frame.dataset.pageSwipe = "back";
        layer.append(left.node, shade);
        left.placeScrolls();
        slide(page, left.node, shade, 1, 0);
      }
      arrival.start(target && !returns ? { ...target.place, conversation: null } : target?.place ?? null);
    },

    drag(at: PhonePlace, to: Entry, leave: () => void): Moved {
      const canSave = !moving && !cover && !arrival.pending;
      cancel();
      const mine = turn;
      moving = true;
      const under = kept.get(to.hash, to.n)?.copy ?? ground();
      const shade = shadeOver();
      const width = frame.clientWidth;
      frame.dataset.pageSwipe = "back";
      layer.append(under.node, shade);
      under.placeScrolls();
      const draw = (part: number) => {
        if (mine !== turn) return;
        const stand = depth(1 - part, width);
        page.style.transform = `translate3d(${stand.front}px, 0, 0)`;
        under.node.style.transform = `translate3d(${stand.under}px, 0, 0)`;
        shade.style.opacity = String(stand.shade);
      };
      draw(0);
      originChanged();
      return {
        reach: width, at: 0, draw,
        end(part, goes) {
          if (mine !== turn) return;
          if (!goes) { slide(page, under.node, shade, part, 0); return; }
          still(page);
          const left = canSave ? kept.save(at.hash, at.n) : null;
          if (left) {
            pop(left, under, part, shade);
            dragTo = to;
            leave();
          } else {
            // Without a copy, the live page must finish moving before the next page mounts.
            slide(page, under.node, shade, part, 1, () => {
              cover = under;
              rest();
              dragTo = to;
              leave();
            });
          }
        },
      };
    },
    cancelDrag(): void { if (dragTo) cancel(); },
    destroy: cancel,
  };
}
