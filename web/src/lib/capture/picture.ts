import PictureWorker from "./picture.worker.ts?worker&inline";
import type { PictureRequest } from "./picture.worker";
import { base64ToBytes } from "../encoding";

export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };

export function between(a: Point, b: Point, width: number, height: number): Box {
  const x = Math.max(0, Math.min(width - 1, Math.floor(Math.min(a.x, b.x))));
  const y = Math.max(0, Math.min(height - 1, Math.floor(Math.min(a.y, b.y))));
  return { x, y, w: Math.max(1, Math.min(width, Math.ceil(Math.max(a.x, b.x))) - x),
    h: Math.max(1, Math.min(height, Math.ceil(Math.max(a.y, b.y))) - y) };
}

export function grip(box: Box | undefined, p: Point, radius: number) {
  if (!box) return "new";
  const x = p.x - box.x, y = p.y - box.y;
  if (x < -radius || y < -radius || x > box.w + radius || y > box.h + radius) return "new";
  // Keep the center available for moving even a small mark.
  const edge = (v: number, length: number) => v <= Math.min(radius, length/3) ? -1 : v >= length - Math.min(radius, length/3) ? 1 : 0;
  const dx = edge(x, box.w), dy = edge(y, box.h);
  if (!dx && !dy) return "move";
  return { dx, dy, cursor: dx && dy ? dx === dy ? "nwse-resize" : "nesw-resize" : dx ? "ew-resize" : "ns-resize" };
}

export function adjust(box: Box, handle: Exclude<ReturnType<typeof grip>, "new">, start: Point, p: Point, width: number, height: number): Box {
  if (handle === "move") return { ...box,
    x: Math.max(0, Math.min(width - box.w, box.x + Math.round(p.x - start.x))),
    y: Math.max(0, Math.min(height - box.h, box.y + Math.round(p.y - start.y))) };
  const { dx, dy } = handle;
  const x = box.x + (dx < 0 ? box.w : 0), y = box.y + (dy < 0 ? box.h : 0);
  return between({ x, y }, {
    x: dx ? x + dx * box.w + Math.round(p.x - start.x) : x + box.w,
    y: dy ? y + dy * box.h + Math.round(p.y - start.y) : y + box.h,
  }, width, height);
}

/** Find small connected contours, including spaces between adjacent letters. Use the
 * same pixels for an iframe, a photograph and a native window. No DOM access or OCR. */
export async function contours({ width, height, data }: ImageData): Promise<Box[]> {
  // A large picture takes a tenth of a second or more. The page answers between two parts of it.
  let turn = performance.now();
  const others = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    turn = performance.now();
  };
  const due = () => performance.now() - turn > 8;
  const mask = new Uint8Array(width * height);
  const queue = new Int32Array(mask.length);
  const differs = (a: number, b: number) => Math.max(Math.abs(data[a] - data[b]),
    Math.abs(data[a+1] - data[b+1]), Math.abs(data[a+2] - data[b+2])) > 43;
  for (let i = width + 1; i < mask.length; i++) {
    if (i % width === 0 && due()) await others();
    if (i % width && (differs(i*4, i*4-4) || differs(i*4, (i-width)*4))) mask[i] = 1;
  }
  const parts: Box[] = [];
  const controls: Box[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (i % width === 0 && due()) await others();
    if (!mask[i]) continue;
    let left = width, right = 0, top = height, bottom = 0, count = 1;
    queue[0] = i;
    mask[i] = 0;
    for (let j = 0; j < count; j++) {
      const index = queue[j], x = index % width, y = Math.floor(index / width);
      left = Math.min(x, left); right = Math.max(x, right);
      top = Math.min(y, top); bottom = Math.max(y, bottom);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const n = index + dy * width + dx;
          if (mask[n] && x+dx >= 0 && x+dx < width) {
            queue[count++] = n;
            mask[n] = 0;
          }
        }
      }
    }
    const w = right-left, h = bottom-top;
    if (count < 5 || h < 2 || w > Math.min(width*.9, 900) || h > height*.7) continue;
    const part = { x: left, y: top, w, h };
    // A button has long straight edges. Keep its label inside one target.
    if (h >= 20 && h <= 72 && w >= h && w <= 360) {
      let horizontal = 0, vertical = 0;
      for (let k = 0; k < count; k++) {
        const x = queue[k] % width, y = Math.floor(queue[k] / width);
        if (x === left || x === right) vertical++;
        if (y === top || y === bottom) horizontal++;
      }
      if (horizontal >= w && vertical >= h) {
        controls.push(part);
        continue;
      }
    }
    parts.push(part);
  }

  // Capitals and ascenders arrive before shorter letters in a top-down scan.
  // Join in horizontal order so that a late letter can bridge two words.
  parts.sort((a,b) => a.x - b.x);
  const rows = new Map<number, Box[]>();
  const found: Box[] = [];
  for (const part of parts) {
    if (due()) await others();
    const band = Math.floor((part.y + part.h/2) / 24);
    let run: Box | undefined, bestOverlap = 0;
    for (let n = band-1; n <= band+1; n++) {
      const row = rows.get(n);
      if (!row) continue;
      for (let k = row.length-1; k >= 0; k--) {
        const b = row[k];
        const gap = part.x - b.x - b.w;
        if (gap > 32) { row.splice(k, 1); continue; }
        const overlap = Math.min(b.y+b.h, part.y+part.h) - Math.max(b.y, part.y);
        const small = Math.min(b.h, part.h), large = Math.max(b.h, part.h);
        if (gap < -Math.max(2, small*.25) || large > 90 || overlap < small*.55 || gap > Math.min(32, large*.8)) continue;
        if (large > small*2.5 && (gap > large*.4 || small > 6)) continue;
        // A detached dot above an i or j must not take the next word from its line.
        if (overlap > bestOverlap) { run = b; bestOverlap = overlap; }
      }
    }
    if (run) {
      const bottom = Math.max(run.y+run.h, part.y+part.h);
      run.y = Math.min(run.y, part.y);
      run.h = bottom-run.y;
      run.w = Math.max(run.w, part.x+part.w-run.x);
    } else {
      found.push(part);
      if (!rows.has(band)) rows.set(band, []);
      rows.get(band)!.push(part);
    }
  }
  const area = (b: Box) => b.w*b.h;
  return [...controls.sort((a,b) => area(a)-area(b)),
    ...found.filter(b => b.w > 3 && b.h >= 4).sort((a,b) => area(a)-area(b))];
}

export async function detector(image: HTMLImageElement) {
  const scan = document.createElement("canvas");
  const scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight),
    image.clientWidth / image.naturalWidth);
  scan.width = Math.max(1, Math.round(image.naturalWidth * scale));
  scan.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = scan.getContext("2d")!;
  ctx.drawImage(image, 0, 0, scan.width, scan.height);
  const targets = await contours(ctx.getImageData(0, 0, scan.width, scan.height));
  return (p: Point) => {
    const x = p.x * scale, y = p.y * scale;
    const r = targets.find(b => x >= b.x && y >= b.y && x <= b.x+b.w && y <= b.y+b.h)
      ?? targets.find(b => x >= b.x-4 && y >= b.y-4 && x <= b.x+b.w+4 && y <= b.y+b.h+4)
      ?? { x: x-43, y: y-19, w: 86, h: 38 };
    const pad = Math.max(2, Math.min(6, Math.round(r.h*.2)));
    return between({ x: (r.x-pad)/scale, y: (r.y-pad)/scale },
      { x: (r.x+r.w+pad)/scale, y: (r.y+r.h+pad)/scale }, image.naturalWidth, image.naturalHeight);
  };
}

/** A mark can stand a little over the edge of the preview that it is on. */
export function holds(region: Box, box: Box, slack: number): boolean {
  return box.x >= region.x - slack && box.y >= region.y - slack &&
    box.x + box.w <= region.x + region.w + slack && box.y + box.h <= region.y + region.h + slack;
}

/** The review thumbnail and the outgoing file share this one encoding. */
export async function renderPicture(image: HTMLImageElement, box: Box, crop: boolean, region?: Box): Promise<string> {
  const scale = Math.max(1, image.naturalWidth / image.clientWidth);
  // Paint the handles and the note before copying the full-resolution bitmap.
  await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const worker = new PictureWorker();
  try {
    const bitmap = await createImageBitmap(image);
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error("Cannot prepare the picture."));
      worker.onerror = fail;
      worker.onmessage = ({ data }: MessageEvent<Blob | null>) => {
        if (!data) return fail();
        const reader = new FileReader();
        reader.onerror = fail;
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(data);
      };
      worker.postMessage({ image: bitmap, scale, box: { ...box }, crop, region: region && { ...region } } satisfies PictureRequest, [bitmap]);
    });
  } finally { worker.terminate(); }
}

export function pictureFile(png: string) {
  const prefix = "data:image/png;base64,";
  if (!png.startsWith(prefix)) throw new Error("Cannot read this picture.");
  return new File([base64ToBytes(png.slice(prefix.length))], "Screen.png", { type: "image/png" });
}
