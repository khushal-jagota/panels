/**
 * Paints the User: the plainest member of the staff family. The drawing is the approved design's
 * (Ticket "A plain character for the User"). It uses the staff artwork's 344 × 344 tile, with one unit
 * square of 100 × 100. Up to 28 px it is a drawing of its own, with its eyes and mouth on whole pixels.
 * Above that it is the portrait, whose felt fibers need the room. A Manager cannot choose it.
 */
import type { Theme } from "../appearance.svelte";

const EDGE = 344;
const UNIT = EDGE / 100;
const SMALL_UP_TO = 28;
const { PI, sin, cos, floor, min, round } = Math;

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
  const small = size <= SMALL_UP_TO, wool = WOOL[theme];
  const canvas = Object.assign(document.createElement("canvas"), { width: EDGE, height: EDGE });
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
  line(jumper, wool.edge, small ? 2 : .65);
  fill(new Path2D("M31 73C31 66 69 66 69 73C67 86 33 86 31 73"), down(69, 83, wool.collar), 1);
  if (!small) for (let rib = 0; rib <= 21; rib++) {
    const t = .18 + rib * (PI - .36) / 21;
    line(new Path2D(`M${50 + 18 * cos(t)} ${72 + 10 * sin(t)}l${-2 * cos(t)} -4`), "#241e1a55", .53);
  }
  fill(new Path2D("M40 50H60V74Q50 81 40 74Z"), down(66, 78, wool.neck));

  // The ears and the head.
  for (const x of [17, 83]) {
    fill(oval(x, 44, 5.6, 6.7), down(38, 51, wool.ear));
    if (!small) fill(oval(x, 44, 2.4, 3.7), wool.ear[2]);
  }
  const head = new Path2D();
  head.roundRect(16, 7, 68, 65, [25, 25, 20, 20]);
  fill(head, globe(44, 34, 48, wool.face), small ? .7 : 1.55);
  p.save();
  p.clip(head);
  p.shadowBlur = small ? 3 : 12;
  p.shadowColor = wool.edge;
  line(head, wool.edge, small ? 7 : 2.4);
  p.restore();

  if (!small) {
    addFibers(p, canvas);
    p.setTransform(UNIT, 0, 0, UNIT, 0, 0);
  }

  // The face. The small one puts its eyes and mouth in the middle of a pixel.
  const pixel = 100 / size;
  const align = (at: number) => small ? (floor(at / pixel) + .5) * pixel : at;
  const eyeLine = align(40), gap = small ? align(13) : 13.2, eye = small ? 7.8 : 6.75, pupil = small ? 4.7 : 3.3;
  for (const side of [-1, 1]) {
    const x = 50 + side * gap;
    fill(oval(x, eyeLine, eye, eye), wool.eye);
    if (!small) line(oval(x, eyeLine, eye, eye), "#58452b55", .5);
    fill(oval(x, eyeLine, pupil, pupil), INK);
  }
  const width = small ? 6 * pixel : 25;
  p.lineCap = small ? "butt" : "round";
  line(new Path2D(`M${50 - width / 2} ${align(56)}h${width}`), INK, small ? pixel * 1.12 : 2.55);
  return canvas;
}

/** Felt: a grain in the wool, then short crossed fibers. The seed is fixed, so every paint is the same. */
function addFibers(p: CanvasRenderingContext2D, canvas: HTMLCanvasElement): void {
  let seed = 4881729;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const image = p.getImageData(0, 0, EDGE, EDGE), data = image.data;
  const noise = Array.from({ length: EDGE * EDGE }, () => random() - .5);
  for (let i = 0; i < noise.length; i++) {
    if (!data[i * 4 + 3]) continue;
    const grain = noise[i] * .48 + (noise[i - 1] + noise[i + EDGE] + noise[i - EDGE - 1]) * .21 + noise[i >> 2] * .08;
    for (let c = i * 4; c < i * 4 + 3; c++) data[c] = data[c] * (1 + grain * .67) + grain * 21;
  }
  p.putImageData(image, 0, 0);
  p.setTransform(1, 0, 0, 1, 0, 0);
  for (let n = 0; n < 43500; n++) {
    const x = random() * EDGE, y = random() * EDGE, at = (floor(y) * EDGE + floor(x)) * 4;
    if (data[at + 3] < 120) continue;
    const angle = random() * 6.28, length = random() * 3.8 + .6, light = .43 + 1.14 * random();
    const [r, g, b] = [0, 1, 2].map((c) => min(255, round(data[at + c] * light)));
    p.strokeStyle = `rgba(${r},${g},${b},${.13 + random() * .31})`;
    p.lineWidth = .48 + random() * .86;
    p.beginPath();
    p.moveTo(x, y);
    p.quadraticCurveTo(x + cos(angle + .46) * length * .67, y + sin(angle + .46) * length * .67, x + cos(angle) * length, y + sin(angle) * length);
    p.stroke();
  }
}

/** Paints the User into a canvas of `canvasPixels(size)` a side. */
export function paintUser(canvas: HTMLCanvasElement, size: number, theme: Theme): void {
  const key = `${theme}-${size <= SMALL_UP_TO ? size : "portrait"}`;
  const tile = tiles.get(key) ?? drawTile(size, theme);
  tiles.set(key, tile);
  const p = canvas.getContext("2d")!;
  p.clearRect(0, 0, canvas.width, canvas.height);
  p.imageSmoothingQuality = "high";
  p.drawImage(tile, 0, 0, canvas.width, canvas.height);
}
