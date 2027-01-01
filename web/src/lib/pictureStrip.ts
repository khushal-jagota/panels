import type { MediaSize } from "./mediaFrame";
import { pictureBox, pictureHeight, type PictureBox } from "./pictureSize";

export const STRIP_GAP = 10;
/** How much of the next picture the reader must see at the edge, and how much it must hide. */
const PEEK = 20;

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
export function pictureBoxes(sizes: readonly (MediaSize | null)[], column: number, clip: number, wraps = false): PictureBox[] {
  if (sizes.length === 1) return [pictureBox(sizes[0]!, column)];
  const widest = wraps ? column : Math.max(1, column - STRIP_GAP - PEEK);
  const height = sizes.reduce<number>((limit, size) => Math.min(limit, pictureHeight(size, widest)), Infinity);
  const at = (scale: number) => sizes.map(size => pictureBox(size, widest * scale, height * scale));
  if (wraps) return at(1);
  let good: PictureBox[] | null = null;
  for (let step = 0; step <= 8; step++) {
    const boxes = at(1 - step * .02);
    const seen = peeks(boxes, clip);
    if (seen.all) return boxes;
    if (seen.first) good ??= boxes;
  }
  return good ?? at(1);
}
