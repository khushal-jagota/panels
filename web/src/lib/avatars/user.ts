/**
 * Paints the User: the plainest member of the staff family. The drawing is the approved design's
 * (Ticket "A plain character for the User"). It uses the staff artwork's 344 × 344 tile, with one unit
 * square of 100 × 100. It is made for 20 to 28 px: its eyes and mouth stand on whole pixels, and it has no
 * felt fibers, which need more room. A Manager cannot choose it.
 */
import type { Theme } from "../appearance.svelte";

const EDGE = 344;
const UNIT = EDGE / 100;
const { PI, floor } = Math;

const INK = "#16130f";
/** Pale oat stands on the dark page, warm gray on the light one. */
const WOOL = {
  dark: {
    face: ["#fff4d8", "#f7e9c9", "#efe0bf", "#d3be96", "#b59c76"], ear: ["#f3e0bb", "#d4bf96", "#998466"], eye: "#fff7dd",
    edge: "#786447", neck: ["#8c785b", "#e6d3ac"], knit: ["#eee0c2", "#d5c29d", "#b39f7e", "#968464", "#71634e"], collar: ["#68583e", "#988262", "#deccab", "#a79576"]
  },
  light: {
    face: ["#f3f1ec", "#e3e1da", "#cfcdc6", "#b0ada5", "#89867f"], ear: ["#dedcd4", "#b0ada5", "#837e76"], eye: "#fffcf4",
    edge: "#625f59", neck: ["#77746d", "#d5d2cb"], knit: ["#dbd9d2", "#bdbab1", "#97948b", "#79766f", "#585652"], collar: ["#55534e", "#807c74", "#c6c2b9", "#9b978f"]
  }
} satisfies Record<Theme, unknown>;

const tiles = new Map<string, HTMLCanvasElement>();

function drawTile(size: number, theme: Theme): HTMLCanvasElement {
  const wool = WOOL[theme];
  const canvas = Object.assign(document.createElement("canvas"), { width: EDGE, height: EDGE });
  // The flag keeps the painting off the graphics card, so every machine draws the approved pixels.
  const p = canvas.getContext("2d", { willReadFrequently: true })!;
  p.scale(UNIT, UNIT);
  p.lineJoin = p.lineCap = "round";

  const oval = (x: number, y: number, a: number, b: number) => { const path = new Path2D(); path.ellipse(x, y, a, b, 0, 0, PI * 2); return path; };
  const fill = (path: Path2D, paint: string | CanvasGradient, shadow = 0) => {
    p.save();
    if (shadow) { p.shadowColor = "#160e08b0"; p.shadowOffsetY = shadow * 2.7; p.shadowBlur = shadow * 4.3; }
    p.fillStyle = paint; p.fill(path); p.restore();
  };
  const line = (path: Path2D, colour: string, width: number) => { p.strokeStyle = colour; p.lineWidth = width; p.stroke(path); };
  const shade = (gradient: CanvasGradient, stops: string[]) => { stops.forEach((stop, i) => gradient.addColorStop(i / (stops.length - 1), stop)); return gradient; };
  const globe = (x: number, y: number, r: number, stops: string[]) => shade(p.createRadialGradient(x, y, 0, x, y, r), stops);
  const down = (top: number, bottom: number, stops: string[]) => shade(p.createLinearGradient(0, top, 0, bottom), stops);

  // The crewneck.
  const jumper = new Path2D("M10 95Q10 75 29 73L39 71H61L71 73Q90 75 90 95Z");
  fill(jumper, globe(30, 75, 60, wool.knit));
  line(jumper, wool.edge, 2);
  fill(new Path2D("M31 73C31 66 69 66 69 73C67 86 33 86 31 73"), down(69, 83, wool.collar), 1);
  fill(new Path2D("M40 50H60V74Q50 81 40 74Z"), down(66, 78, wool.neck));

  // The ears and the head.
  for (const x of [17, 83]) fill(oval(x, 44, 5.6, 6.7), down(38, 51, wool.ear));
  const head = new Path2D();
  head.roundRect(16, 7, 68, 65, [25, 25, 20, 20]);
  fill(head, globe(44, 34, 48, wool.face), .7);
  p.save();
  p.clip(head);
  p.shadowBlur = 3;
  p.shadowColor = wool.edge;
  line(head, wool.edge, 7);
  p.restore();

  // The face. Its eyes and mouth stand in the middle of a pixel.
  const pixel = 100 / size;
  const align = (at: number) => (floor(at / pixel) + .5) * pixel;
  const eyeLine = align(40), gap = align(13);
  for (const side of [-1, 1]) {
    const x = 50 + side * gap;
    fill(oval(x, eyeLine, 7.8, 7.8), wool.eye);
    fill(oval(x, eyeLine, 4.7, 4.7), INK);
  }
  const width = 6 * pixel;
  p.lineCap = "butt";
  line(new Path2D(`M${50 - width / 2} ${align(56)}h${width}`), INK, pixel * 1.12);
  return canvas;
}

/** Paints the User into a canvas of `canvasPixels(size)` a side. */
export function paintUser(canvas: HTMLCanvasElement, size: number, theme: Theme): void {
  const key = `${theme}-${size}`;
  const tile = tiles.get(key) ?? drawTile(size, theme);
  tiles.set(key, tile);
  const p = canvas.getContext("2d")!;
  p.clearRect(0, 0, canvas.width, canvas.height);
  p.imageSmoothingQuality = "high";
  p.drawImage(tile, 0, 0, canvas.width, canvas.height);
}
