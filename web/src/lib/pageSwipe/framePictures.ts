/** Pictures of the HTML on a page. The page cannot copy what a frame shows, so the Mac app takes a
 *  picture of the window, and a copy of the page holds it in the place of the frame. */
import { desktopBridge } from "../../desktop/bridge";
import { PRIVATE_PLACES } from "../privatePlaces";
import { PICTURE_WAIT_MS } from "./config";
import { pageCover } from "./pagePlace.svelte";

/** `shot` is the part of the window on the picture, and `box` is the place of the frame then. */
type Picture = { image: HTMLImageElement; shot: DOMRect; box: DOMRect; at: number };
const pictures = new WeakMap<HTMLIFrameElement, Picture>();

// Asked for as the app starts. The desktop app gives it one time, so no HTML can take it later.
const take = (() => {
  try { return desktopBridge()?.pagePictures?.() ?? null; } catch { return null; }
})();
let taking: Promise<void> | null = null;

const same = (a: DOMRect, b: DOMRect) => a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

function framesOnScreen(iframes: HTMLCollectionOf<HTMLIFrameElement>, pane: DOMRect): { frame: HTMLIFrameElement; box: DOMRect }[] {
  return [...iframes].flatMap((frame) => {
    if (!frame.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
    const box = frame.getBoundingClientRect();
    return box.width && box.height && box.top < pane.bottom && box.bottom > pane.top && box.left < pane.right && box.right > pane.left
      ? [{ frame, box }] : [];
  });
}

/** Takes the pictures that the page needs before it leaves, unless they are newer than `maxAge`. Null when
 *  there is nothing to wait for. Pass `waitMs = 0` to warm the capture without waiting. */
export function pictureFrames(page: HTMLElement, maxAge = 0, waitMs = PICTURE_WAIT_MS): Promise<void> | null {
  if (!take || pageCover.up) return null;
  const iframes = page.getElementsByTagName("iframe");
  if (iframes.length === 0 || page.querySelector(PRIVATE_PLACES)) return null;
  const pane = page.getBoundingClientRect(), now = performance.now();
  const frames = framesOnScreen(iframes, pane);
  if (frames.length === 0 || frames.every(({ frame, box }) => {
    const last = pictures.get(frame);
    return last && now - last.at < maxAge && same(last.box, box);
  })) return null;
  if (!taking) {
    const left = Math.ceil(pane.left), top = Math.ceil(pane.top);
    const shot = new DOMRect(left, top, Math.floor(pane.right) - left, Math.floor(pane.bottom) - top);
    const mine = take({ x: shot.x, y: shot.y, width: shot.width, height: shot.height }).then(async (src) => {
      const image = new Image();
      image.src = src;
      image.decoding = "sync";
      await image.decode();
      // A page that moved or changed meanwhile can be another page on the picture.
      if (!same(pane, page.getBoundingClientRect())) return;
      for (const { frame, box } of frames) if (frame.isConnected && same(box, frame.getBoundingClientRect())) pictures.set(frame, { image, shot, box, at: now });
    }).catch(() => {}).finally(() => { if (taking === mine) taking = null; });
    taking = mine;
  }
  if (waitMs <= 0) return null;
  return Promise.race([taking, new Promise<void>((done) => { setTimeout(done, waitMs); })]);
}

export function pictureThePage(maxAge: number, waitMs = PICTURE_WAIT_MS): Promise<void> | null {
  const page = take && document.querySelector<HTMLElement>("[data-page-frame] > section");
  return page ? pictureFrames(page, maxAge, waitMs) : null;
}

/** What stands for a frame in a copy: its last picture, or an empty box of its size. */
export function pictureOf(source: HTMLIFrameElement): HTMLElement {
  const box = document.createElement("div");
  box.className = source.className;
  box.style.cssText = source.style.cssText;
  // Large HTML has `height:auto !important`, and only a minimum height holds the box open there.
  Object.assign(box.style, { boxSizing: "border-box", flex: "none", overflow: "hidden", position: "relative",
    width: `${source.offsetWidth}px`, height: `${source.offsetHeight}px`, minHeight: `${source.offsetHeight}px` });
  const last = pictures.get(source);
  if (!last) return box;
  // A design is drawn smaller, and its box has the size from before that.
  const scale = last.box.width / source.offsetWidth || 1;
  const image = last.image.cloneNode() as HTMLImageElement;
  image.alt = "";
  Object.assign(image.style, { position: "absolute", maxWidth: "none", margin: "0", left: `${(last.shot.left - last.box.left) / scale}px`, top: `${(last.shot.top - last.box.top) / scale}px`,
    width: `${last.shot.width / scale}px`, height: `${last.shot.height / scale}px` });
  box.append(image);
  return box;
}
