import { answerCapture, captureWorkers } from "../src/lib/capture/send";
import type { NavigationTicket } from "../src/lib/navigation/presentation";
import { between, contours, pictureFile } from "../src/lib/capture/picture";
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

describe("screen selection", () => {
  it("keeps reverse drags and corner adjustments inside the picture", () => {
    expect(between({ x: 100.1, y: 201 }, { x: -3, y: 7.7 }, 100, 200)).toEqual({ x: 0, y: 7, w: 100, h: 193 });
    expect(between({ x: 100, y: 200 }, { x: 100, y: 200 }, 100, 200)).toEqual({ x: 99, y: 199, w: 1, h: 1 });
  });
  it("groups adjacent letters separately from the bar underneath", () => {
    const width = 100, height = 80;
    const data = new Uint8ClampedArray(width * height * 4);
    for (const [left, top, w, h] of [[15, 5, 6, 12], [25, 5, 7, 12], [35, 5, 7, 12], [10, 25, 40, 45]]) {
      for (let y = top; y < top+h; y++) for (let x = left; x < left+w; x++) data[4*(y*width+x)] = 180;
    }
    expect(contours({ width, height, data } as ImageData)).toEqual([
      { x: 15, y: 5, w: 27, h: 12 }, { x: 10, y: 25, w: 40, h: 45 },
    ]);
  });
  it("sends the bytes of the selected output only", async () => {
    const file = pictureFile("data:image/png;base64,AQID");
    expect(file.type).toBe("image/png");
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(() => pictureFile("data:,")).toThrow();
  });
});

describe("capture destination", () => {
  const active = { id: "w", conversation_id: "one", title: "Sales", manager_title: "Store" } as NavigationTicket;
  it("uses the current Worker and excludes closed or damaged conversations", () => {
    const workers = captureWorkers([active, { ...active, id: "done", terminal: true },
      { ...active, id: "broken", integrity_error: { reason: "missing" } },
      { ...active, id: "new", conversation_id: null }], active.id);
    expect(workers.map(w => [w.id, w.current])).toEqual([["w", true], ["new", false]]);
  });
  it("refuses a stale recipient before reading any image bytes", async () => {
    const worker = captureWorkers([active], null)[0];
    const request = { kind: "send" as const, send: { worker, png: "", note: "Check" } };
    expect(await answerCapture(request, [{ ...active, conversation_id: "two" }], active.id))
      .toMatchObject({ status: "error", reason: expect.stringContaining("conversation changed") });
  });
});
