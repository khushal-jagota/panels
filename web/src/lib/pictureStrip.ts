import type { MediaSize } from "./mediaFrame";

export type PictureBox = { width: number; height: number; /** Only the top shows. */ cut: boolean };

export const STRIP_GAP = 10;
/** The shape of a picture whose size nobody knows yet: a computer screen. */
const USUAL_SIZE: MediaSize = { width: 1600, height: 1000 };
/** A taller picture shows its top. A whole phone screen is wider than this. */
const TALLEST_SHAPE = .42;
/** How much of the next picture the reader must see at the edge, and how much it must hide. */
const PEEK = 28;
const SMALLEST_SCALE = .7;

function box(size: MediaSize | null, height: number, width: number): PictureBox {
  const own = size ?? USUAL_SIZE;
  const shape = Math.max(TALLEST_SHAPE, own.width / own.height);
  const drawn = Math.min(width, height * shape, own.width);
  return { width: Math.round(drawn), height: Math.round(drawn / shape), cut: own.width / own.height < TALLEST_SHAPE };
}

/** Whether the edge cuts a picture at the start (`first`) and wherever the reader stops. */
function peeks(boxes: readonly PictureBox[], clip: number): { first: boolean; all: boolean } {
  const starts: number[] = [];
  let total = 0;
  for (const { width } of boxes) { starts.push(total); total += width + STRIP_GAP; }
  total -= STRIP_GAP;
  const seen = (start: number) => start + clip >= total
    || boxes.some(({ width }, at) => starts[at]! + PEEK <= start + clip && start + clip <= starts[at]! + width - PEEK);
  return { first: seen(0), all: starts.every(seen) };
}

/** Each picture whole and in its own shape. `column` is the width of the text, and `clip` is where
 *  the strip ends: a card lets it run to its own edge. */
export function pictureBoxes(sizes: readonly (MediaSize | null)[], column: number, clip: number, height: number): PictureBox[] {
  if (sizes.length === 1) return [box(sizes[0]!, height, column)];
  let good: PictureBox[] | null = null;
  const widest = column - STRIP_GAP - PEEK;
  const at = (scale: number) => sizes.map(size => box(size, height * scale, widest * scale));
  for (let scale = 1; scale >= SMALLEST_SCALE; scale -= .02) {
    const boxes = at(scale);
    const seen = peeks(boxes, clip);
    if (seen.all) return boxes;
    if (seen.first) good ??= boxes;
  }
  return good ?? at(1);
}
