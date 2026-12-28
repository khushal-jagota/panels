import { box, cloth, slab, stitch } from "./draw";
import { MONTHS } from "./looks";

/** A month that is closed: its own paper and its own ribbon. */
export function parcel(month: string, size: number, sharp = 2): HTMLCanvasElement {
  const look = MONTHS[Number(month.slice(5))], canvas = slab(size * sharp), p = canvas.getContext("2d")!, w = size * .8, h = size * .62, x = (size - w) / 2, y = size * .32, band = size * .15, cx = size / 2, r = size * .17;
  canvas.style.width = canvas.style.height = `${size}px`; canvas.setAttribute("aria-hidden", "true"); p.scale(sharp, sharp);
  box(p, x, y, w, h, size * .05, look.paper, size * .03); if (size > 60) stitch(p, x, y, w, h, size * .05, look.edge, size * .035, 1.2);
  const strip = (left: number, top: number, wide: number, high: number) => { p.save(); p.shadowColor = "rgba(8,4,12,.3)"; p.shadowBlur = size * .03; p.shadowOffsetY = size * .01; p.fillStyle = cloth(p, look.ribbon); p.fillRect(left, top, wide, high); p.restore(); };
  strip(x, y + h * .42, w, band); strip(cx - band / 2, y, band, h);
  for (const side of [-1, 1]) {
    p.save(); p.translate(cx, y + size * .01); p.scale(side, 1); p.rotate(-.24); p.shadowColor = "rgba(8,4,12,.35)"; p.shadowBlur = size * .03; p.shadowOffsetY = size * .015; p.fillStyle = cloth(p, look.ribbon);
    p.beginPath(); p.moveTo(0, 0); p.bezierCurveTo(r * .5, -r * 1.25, r * 2.05, -r * 1.05, r * 1.8, 0); p.bezierCurveTo(r * 1.9, r * .55, r * .6, r * .5, 0, 0); p.fill(); p.shadowColor = "transparent";
    p.fillStyle = "#1a0f08"; p.globalAlpha = .32; p.beginPath(); p.ellipse(r * 1.14, -r * .17, r * .42, r * .27, .1, 0, Math.PI * 2); p.fill(); p.restore();
  }
  box(p, cx - r * .36, y - r * .36, r * .72, r * .72, r * .2, look.ribbon, size * .012); return canvas;
}
