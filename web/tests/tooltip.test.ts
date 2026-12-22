// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { holdTitle, placeTooltip } from "../src/lib/tooltip";

const settled = () => new Promise((resolve) => setTimeout(resolve));

// The tooltip takes a control's title while the pointer is on it. A title that it lost, or put back
// over a newer one, would leave the control with no name or a wrong one for a screen reader.
describe("the tooltip's hold on a title", () => {
  it("gives back the title that the page wrote last", async () => {
    const button = document.createElement("button");
    button.title = "Copy";
    const changed = vi.fn();
    const held = holdTitle(button, changed);
    expect([held.text(), button.getAttribute("title")]).toEqual(["Copy", ""]);

    button.title = "Copied";
    await settled();
    expect([held.text(), button.getAttribute("title"), changed.mock.calls.length]).toEqual(["Copied", "", 1]);
    held.release();
    expect(button.title).toBe("Copied");

    const again = holdTitle(button, changed);
    button.removeAttribute("title");
    again.release();
    expect(button.hasAttribute("title")).toBe(false);
  });
});

describe("where the tooltip stands", () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const tip = { width: 200, height: 26 };

  it("covers no row of a menu, and keeps one side for the whole menu", () => {
    const menu = box(700, 100, 160, 140);
    const wide = placeTooltip(box(704, 104, 152, 32), menu, tip, { width: 1280, height: 800 }, 720);
    expect([wide.side, wide.left]).toEqual(["right", 866]);
    // A short name fits on the right here, but the menu's longest one does not.
    const near = placeTooltip(box(704, 104, 152, 32), menu, { width: 40, height: 26 }, { width: 1000, height: 800 }, 720);
    expect([near.side, near.left]).toEqual(["left", 654]);
    const narrow = placeTooltip(box(84, 104, 152, 32), box(80, 100, 160, 140), tip, { width: 320, height: 800 }, 100);
    expect(narrow.top).toBeGreaterThanOrEqual(246);
  });

  it("stays in the window, above a control at its foot", () => {
    const low = placeTooltip(box(0, 770, 30, 28), null, tip, { width: 1280, height: 800 }, 10);
    expect([low.side, low.left, low.top]).toEqual(["top", 8, 738]);
  });
});
