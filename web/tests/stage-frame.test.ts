// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import StageTopCard from "../src/components/stage/StageTopCard.svelte";
import StageTopLine from "../src/components/stage/StageTopLine.svelte";
import { stageSidebar, stageTopLineName } from "../src/lib/stage/frame.svelte";
import { foldedActionCount } from "../src/lib/stage/topLineFold";

describe("the Stage's top card", () => {
  // Risks: only the app gets the window's drag region, which in a browser is a dead strip over the
  // page. The press and the click after it both change the sidebar, so it comes straight back.
  it("draws the drag region only in the desktop window, and its button changes the sidebar once, when the finger goes down", () => {
    const draw = () => mount(StageTopCard, { target: document.body, props: { reviewCount: 2 } });
    document.documentElement.setAttribute("data-desktop-window", "");
    const desktop = draw();
    expect(document.querySelector(".window-drag-region")).not.toBeNull();
    void unmount(desktop);
    document.documentElement.removeAttribute("data-desktop-window");

    const browser = draw();
    expect(document.querySelector(".window-drag-region")).toBeNull();
    const button = document.querySelector<HTMLButtonElement>("[data-stage-sidebar-button]")!;
    expect(button.getAttribute("aria-label")).toBe("Hide sidebar");
    const press = (init: PointerEventInit = {}) => { button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, ...init })); flushSync(); };
    const click = (detail: number) => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); flushSync(); };
    press();
    expect(stageSidebar.hidden).toBe(true);
    click(1);
    expect(stageSidebar.hidden).toBe(true);
    // The keyboard clicks without a press.
    click(0);
    expect(stageSidebar.hidden).toBe(false);
    press({ button: 2 });
    expect(stageSidebar.hidden).toBe(false);
    press();
    // The finger left the button, so no click came. The keyboard still works.
    click(0);
    expect(stageSidebar.hidden).toBe(false);
    void unmount(browser);
  });
});

describe("a narrow top line", () => {
  const line = (rowWidth: number) => foldedActionCount({
    rowWidth, contextWidth: 300, contextMinWidth: 140, actionWidths: [100, 100, 100], rowGap: 12, moreWidth: 30
  });

  it("shortens the place to 140, or keeps a shorter one at its own width, before any action folds", () => {
    expect(line(140 + 12 + 300)).toBe(0);
    expect(foldedActionCount({ rowWidth: 80 + 12 + 300, contextWidth: 80, contextMinWidth: 140, actionWidths: [100, 100, 100], rowGap: 12, moreWidth: 30 })).toBe(0);
  });

  it("then folds the actions, last first, making room for the menu button", () => {
    expect(line(140 + 12 + 300 - 1)).toBe(1);
    expect(line(140 + 12 + 200 + 30)).toBe(1);
    expect(line(140 + 12 + 200 + 30 - 1)).toBe(2);
    expect(line(100)).toBe(3);
  });
});

describe("the top line title reader", () => {
  it("skips hidden children and matches visible InlineEdit text without layout", () => {
    const panel = document.createElement("div");
    const heading = document.createElement("div");
    heading.setAttribute("data-page-title", "");
    heading.innerHTML = `<div class="ed" contenteditable="true">Ticket<br>title</div><span hidden>Secret</span><span style="display:none">Also hidden</span>`;
    panel.append(heading);
    document.body.append(panel);
    const mounted = mount(StageTopLine, { target: panel });
    flushSync();
    expect(stageTopLineName.text).toBe("Ticket title");
    void unmount(mounted);
    panel.remove();
  });
});
