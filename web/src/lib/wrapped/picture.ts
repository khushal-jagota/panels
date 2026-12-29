import { box, cloth, slab, stitch, words } from "./draw";
import type { Look } from "./looks";

/** What stands on the ledge of a picture: the address, who made it, and a line for a person who sees it and wants one. */
export type Ledge = { address: string; credit: string; call: string };

/** One page as a picture of 1080 by 1920. It draws the words where the browser put them. */
export function pagePicture(section: Element, look: Look, over: boolean, { address, credit, call }: Ledge, canvas = slab(1080, 1920)): HTMLCanvasElement {
  const w = 360, h = 640, sharp = 3, p = canvas.getContext("2d")!, base = section.getBoundingClientRect(), foot = h - 64; p.setTransform(sharp, 0, 0, sharp, 0, 0);
  p.fillStyle = cloth(p, look.bg); p.fillRect(0, 0, w, h);
  const scene = () => p.drawImage(section.querySelector("canvas")!, 0, 0, w, h);
  if (!over) scene();
  p.save(); p.shadowColor = "rgba(0,0,0,.35)"; p.shadowBlur = 14 * sharp; p.shadowOffsetY = -5 * sharp; p.fillStyle = look.ledge; p.fillRect(0, foot, w, 64); p.restore(); p.fillStyle = cloth(p, look.ledge); p.fillRect(0, foot, w, 64);
  p.save(); p.strokeStyle = look.stitch; p.lineWidth = 1.4; p.setLineDash([5, 4]); p.beginPath(); p.moveTo(0, foot + 7.5); p.lineTo(w, foot + 7.5); p.stroke(); p.restore();
  for (const tile of section.querySelectorAll<HTMLElement>(".q>div")) {
    const at = tile.getBoundingClientRect(), x = at.x - base.x, y = at.y - base.y, own = getComputedStyle(tile);
    box(p, x, y, at.width, at.height, 12, own.getPropertyValue("--b").trim(), 2); p.save(); p.globalAlpha = .4; stitch(p, x, y, at.width, at.height, 12, own.color, 5, 1.4); p.restore();
  }
  const walk = document.createTreeWalker(section, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const text = node.nodeValue!, parent = node.parentElement!, own = getComputedStyle(parent); if (!text.trim()) continue;
    let clear = 1; for (let el: Element | null = parent; el && el !== section; el = el.parentElement) clear *= Number(getComputedStyle(el).opacity);
    p.save(); p.globalAlpha = clear; p.font = `${own.fontWeight} ${own.fontSize} ${own.fontFamily}`; p.fillStyle = own.color; p.textBaseline = "alphabetic"; p.textAlign = "left"; if ("letterSpacing" in p) p.letterSpacing = own.letterSpacing === "normal" ? "0px" : own.letterSpacing;
    const place = (from: number, to: number) => { range.setStart(node, from); range.setEnd(node, to); return range.getClientRects(); };
    const put = (from: number, to: number) => { const at = place(from, to)[0], part = text.slice(from, to), size = p.measureText(part); if (at) p.fillText(part, at.x - base.x, at.y - base.y + (at.height - size.fontBoundingBoxAscent - size.fontBoundingBoxDescent) / 2 + size.fontBoundingBoxAscent); };
    for (const { index, 0: word } of text.matchAll(/\S+/g)) {
      const end = index + word.length; let from = index;
      // A long word can stand on two lines, so each line of it is drawn alone.
      if (place(index, end).length > 1) for (let i = index + 1; i < end; i++) if (place(i, i + 1)[0]?.y > place(from, from + 1)[0]?.y + 2) { put(from, i); from = i; }
      put(from, end);
    }
    p.restore();
  }
  if (over) scene();
  // A long address stands over the small line. A short one stands beside it.
  const under = !!call || address.length > 18; words(p, address, 20, foot + (under ? 34 : 42), 22, "#fff3e2", "left"); p.globalAlpha = .9;
  if (under) words(p, call || credit, 20, foot + 52, 12.5, "#fff3e2", "left", "sans"); else words(p, credit, w - 20, foot + 41, 12.5, "#fff3e2", "right", "sans"); p.globalAlpha = 1;
  return canvas;
}
