import type { MediaSize } from "./mediaFrame";
import { pictureBox, type PictureBox } from "./pictureSize";

export const STRIP_GAP = 10;
/** How much of the next picture the reader must see at the edge, and how much it must hide. */
const PEEK = 20;
const SMALLEST_SCALE = .85;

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
export function pictureBoxes(sizes: readonly (MediaSize | null)[], column: number, clip: number): PictureBox[] {
  if (sizes.length === 1) return [pictureBox(sizes[0]!, column)];
  let good: PictureBox[] | null = null;
  const widest = column - STRIP_GAP - PEEK;
  const at = (scale: number) => sizes.map(size => pictureBox(size, widest * scale, scale));
  for (let scale = 1; scale >= SMALLEST_SCALE; scale -= .02) {
    const boxes = at(scale);
    const seen = peeks(boxes, clip);
    if (seen.all) return boxes;
    if (seen.first) good ??= boxes;
  }
  return good ?? at(1);
}
