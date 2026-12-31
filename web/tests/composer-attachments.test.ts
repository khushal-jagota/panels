import { between, contours } from "../src/lib/capture/picture";
import { describe, expect, it } from "vitest";
import { attachmentDisplayName } from "../src/components/conversation/composer/attachments";

describe("a pending attachment tile", () => {
  it("cuts a long name in its middle so its start and kind survive", () => {
    expect(attachmentDisplayName("ci-run-4812.txt")).toBe("ci-run-4812.txt");
    const cut = attachmentDisplayName("export-weekly-retention-cohorts-2026-11-v1.csv");
    expect(Array.from(cut).length).toBeLessThanOrEqual(26);
    expect(cut).toContain("…");
    expect(cut.startsWith("export-")).toBe(true);
    expect(cut.endsWith("v1.csv")).toBe(true);
  });
});

it("isolates a label above a bar and clips the adjusted selection to the picture", async () => {
  const width = 100, height = 80;
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [left, top, w, h] of [[15, 5, 6, 12], [25, 5, 7, 12], [35, 5, 7, 12], [10, 25, 40, 45]]) {
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) data[4 * (y * width + x)] = 180;
  }
  const boxes = await contours({ width, height, data } as ImageData);
  expect(boxes).toEqual([{ x: 15, y: 5, w: 27, h: 12 }, { x: 10, y: 25, w: 40, h: 45 }]);
  const label = boxes[0];
  const corner = { x: label.x + label.w, y: label.y + label.h };
  expect(between(corner, label, width, height)).toEqual(label);
  expect(between({ x: 100.1, y: 201 }, { x: -3, y: 7.7 }, width, height)).toEqual({ x: 0, y: 7, w: 100, h: 73 });
  expect(between({ x: width, y: height }, { x: width, y: height }, width, height)).toEqual({ x: 99, y: 79, w: 1, h: 1 });
});
