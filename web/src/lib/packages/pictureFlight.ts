import type { Attachment } from "svelte/attachments";
import { move } from "../motion/engine";
import { pageCover } from "../pageSwipe/pagePlace.svelte";

/* The picture of a package travels between its card and its page. The two never stand on the screen
   together, so a copy of the first one waits until the second one is drawn. */

type Kind = "card" | "page";
type Left = { kind: Kind; box: DOMRect; copy: HTMLElement };
/** A page that comes later than this has nothing to continue. */
const KEPT_MS = 1000;
let left = new Map<string, Left>();
let forget: ReturnType<typeof setTimeout> | undefined;
let watching = false;

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where an element stands when the moves that now run have ended. */
export function restingBox(node: Element): DOMRect {
  const box = node.getBoundingClientRect();
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (!at.getAnimations().length) continue;
    const moved = new DOMMatrix(getComputedStyle(at).transform);
    box.x -= moved.m41;
    box.y -= moved.m42;
  }
  return box;
}

function copyOf(node: HTMLElement): HTMLElement {
  const copy = node.cloneNode(true) as HTMLElement;
  const canvases = (root: HTMLElement) => root instanceof HTMLCanvasElement ? [root] : [...root.querySelectorAll("canvas")];
  const drawn = canvases(node);
  canvases(copy).forEach((canvas, index) => canvas.getContext("2d")?.drawImage(drawn[index]!, 0, 0));
  copy.querySelector("svg")?.setAttribute("preserveAspectRatio", "xMaxYMax slice");
  copy.removeAttribute("data-package-picture");
  copy.setAttribute("aria-hidden", "true");
  Object.assign(copy.style, { position: "fixed", zIndex: "90", margin: "0", pointerEvents: "none", visibility: "visible" });
  return copy;
}
function place(copy: HTMLElement, box: DOMRect): void {
  Object.assign(copy.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
  document.body.append(copy);
}

/** A copy goes from one place to the other. */
export async function fly(node: HTMLElement, from: DOMRect, to: DOMRect): Promise<void> {
  const copy = copyOf(node);
  place(copy, to);
  await move(copy, { x: 0, y: 0, width: to.width, height: to.height }, "move", {
    from: { x: from.x - to.x, y: from.y - to.y, width: from.width, height: from.height },
  }).finished;
  copy.remove();
}

function remember(): void {
  left = new Map();
  clearTimeout(forget);
  if (calm() || pageCover.up) return;
  for (const node of document.querySelectorAll<HTMLElement>("[data-package-picture]")) {
    const box = node.getBoundingClientRect();
    if (!box.width || box.bottom < 0 || box.top > window.innerHeight) continue;
    left.set(node.dataset.packagePicture!, { kind: node.dataset.pictureKind as Kind, box, copy: copyOf(node) });
  }
  forget = setTimeout(() => { left = new Map(); }, KEPT_MS);
}

const nextFrame = () => new Promise((done) => requestAnimationFrame(done));

/** `drawn` ends when the character is on the picture. */
export function travelingPicture(id: string, kind: Kind, drawn: Promise<void>): Attachment<HTMLElement> {
  return (node) => {
    if (!watching) {
      watching = true;
      // The old page is gone when "hashchange" comes.
      window.addEventListener("popstate", remember, { capture: true });
    }
    const before = left.get(id);
    if (!before || before.kind === kind) return;
    left.delete(id);
    node.style.visibility = "hidden";
    place(before.copy, before.box);
    let gone = false;
    void (async () => {
      // The file of the character can fail to load.
      await Promise.race([drawn, new Promise((done) => setTimeout(done, KEPT_MS))]);
      // The scene draws after its size is known, and the page scrolls to its place first.
      await nextFrame();
      await nextFrame();
      if (!gone) {
        const flight = fly(node, before.box, restingBox(node));
        before.copy.remove();
        await flight;
      }
      node.style.visibility = "";
    })();
    return () => { gone = true; before.copy.remove(); };
  };
}
