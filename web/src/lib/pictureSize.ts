import type { MediaSize } from "./mediaFrame";

/** The one size of a picture or film among text: large enough to recognize. A press opens it large.
 *  `PictureSize.swift` holds the same rule for the iPhone app. */
export const PICTURE_HEIGHT = 160;
/** A phone screen is too narrow to recognize at the height of a computer screen. */
export const UPRIGHT_PICTURE_HEIGHT = 240;
/** The shape of a picture whose size nobody knows yet: a computer screen. */
const USUAL_SIZE: MediaSize = { width: 1600, height: 1000 };
/** A taller picture shows its top. A whole phone screen is wider than this. */
const TALLEST_SHAPE = .42;

export type PictureBox = { width: number; height: number; /** Only the top shows. */ cut: boolean };

/** A small original can leave space in its slot without shrinking the rest of the row. */
export function pictureHeight(size: MediaSize | null, width: number): number {
  const own = size ?? USUAL_SIZE;
  const shape = Math.max(TALLEST_SHAPE, own.width / own.height);
  return Math.min(shape < 1 ? UPRIGHT_PICTURE_HEIGHT : PICTURE_HEIGHT, width / shape);
}

/** `width` is the room that the text has. */
export function pictureBox(size: MediaSize | null, width = Infinity, rowHeight?: number): PictureBox {
  const own = size ?? USUAL_SIZE;
  const shape = Math.max(TALLEST_SHAPE, own.width / own.height);
  const height = rowHeight ?? pictureHeight(size, width);
  const drawn = Math.min(height, own.width / shape);
  return { width: Math.max(1, Math.round(drawn * shape)), height: Math.max(1, Math.round(drawn)), cut: own.width / own.height < TALLEST_SHAPE };
}

/** The limit alone, for a picture inside an author's design. It keeps its shape if the design sets a height. */
export function pictureLimitStyle(size: MediaSize | null): string {
  const { width, height, cut } = pictureBox(size);
  if (cut) return `width: ${width}px; height: ${height}px; max-height: none`;
  return `max-height: ${size && size.width < size.height ? UPRIGHT_PICTURE_HEIGHT : PICTURE_HEIGHT}px`;
}

/** The same box as a style, for a place that measures nothing. */
export function pictureBoxStyle(size: MediaSize | null): string {
  const { width, height } = pictureBox(size);
  return `width: ${width}px; aspect-ratio: ${width} / ${height}`;
}
