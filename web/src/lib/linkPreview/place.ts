import { GAP, MARGIN, OUTDENT, PICTURE_FRAME, WIDEST_FILLED } from "./config";

export type Box = { left: number; top: number; right: number; bottom: number };
type Size = { width: number; height: number };

export function lineAt<Line extends Box>(lines: readonly Line[], x: number, y: number): Line | undefined {
  return lines.find((line) => x >= line.left - 4 && x <= line.right + 4 && y >= line.top - 3 && y <= line.bottom + 3) ?? lines[0];
}

export function placeAtLine(line: Box, preview: Size, screen: Size): { left: number; top: number; side: "top" | "bottom" } {
  const within = (value: number, size: number, room: number) => Math.max(MARGIN, Math.min(value, room - size - MARGIN));
  const above = line.top - GAP - preview.height;
  const below = line.bottom + GAP + preview.height <= screen.height - MARGIN
    || (above < MARGIN && screen.height - line.bottom > line.top);
  return {
    left: Math.round(within(line.left - OUTDENT, preview.width, screen.width)),
    top: Math.round(within(below ? line.bottom + GAP : above, preview.height, screen.height)),
    side: below ? "bottom" : "top"
  };
}

export function roomAtLine(line: Box, screen: Size): number {
  return Math.max(screen.height - line.bottom, line.top) - GAP - MARGIN;
}

export function showsWhole({ width, height }: Size): boolean {
  return height >= width || width > height * WIDEST_FILLED || width < PICTURE_FRAME.width || height < PICTURE_FRAME.height;
}
