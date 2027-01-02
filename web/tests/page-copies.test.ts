// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { copyPage } from "../src/lib/pageSwipe/pageCopies";

function setRect(el: Element, rect: { top: number; bottom: number; left?: number; right?: number; width?: number; height?: number }, clientRectsCount = 1): void {
  const left = rect.left ?? 0;
  const width = rect.width ?? (rect.right !== undefined ? rect.right - left : 200);
  const height = rect.height ?? rect.bottom - rect.top;
  const right = rect.right ?? left + width;
  const domRect = {
    x: left,
    y: rect.top,
    top: rect.top,
    bottom: rect.bottom,
    left,
    right,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue(domRect);
  vi.spyOn(el, "getClientRects").mockReturnValue(
    (clientRectsCount > 0 ? [domRect] : []) as unknown as DOMRectList,
  );
}

describe("copyPage", () => {
  it("skips [hidden] subtrees without measuring or recursing into descendants", () => {
    const page = document.createElement("section");
    document.body.append(page);
    setRect(page, { top: 0, bottom: 800, width: 600, height: 800 });

    const hiddenPane = document.createElement("div");
    hiddenPane.hidden = true;
    const hiddenChild = document.createElement("span");
    hiddenChild.textContent = "should not be cloned";
    hiddenPane.append(hiddenChild);
    page.append(hiddenPane);

    const hiddenRectSpy = vi.spyOn(hiddenPane, "getBoundingClientRect");
    const childRectSpy = vi.spyOn(hiddenChild, "getBoundingClientRect");

    const copied = copyPage(page);
    expect(copied).not.toBeNull();
    expect(hiddenRectSpy).not.toHaveBeenCalled();
    expect(childRectSpy).not.toHaveBeenCalled();
    expect(copied!.node.querySelector("div")?.childNodes.length).toBe(0);

    page.remove();
  });

  it("skips collapsed 0x0 display:none subtrees but preserves display:contents children", () => {
    const page = document.createElement("section");
    document.body.append(page);
    setRect(page, { top: 0, bottom: 800, width: 600, height: 800 });

    const collapsed = document.createElement("div");
    collapsed.style.display = "none";
    const collapsedChild = document.createElement("p");
    collapsedChild.textContent = "hidden details";
    collapsed.append(collapsedChild);
    setRect(collapsed, { top: 0, bottom: 0, width: 0, height: 0 }, 0);
    const collapsedChildSpy = vi.spyOn(collapsedChild, "getBoundingClientRect");

    const contents = document.createElement("div");
    contents.style.display = "contents";
    const visibleChild = document.createElement("p");
    visibleChild.textContent = "visible inside display:contents";
    contents.append(visibleChild);
    setRect(contents, { top: 0, bottom: 0, width: 0, height: 0 }, 0);
    setRect(visibleChild, { top: 20, bottom: 60, width: 200, height: 40 });

    page.append(collapsed, contents);

    const copied = copyPage(page);
    expect(copied).not.toBeNull();
    expect(collapsedChildSpy).not.toHaveBeenCalled();
    expect(copied!.node.textContent).not.toContain("hidden details");
    expect(copied!.node.textContent).toContain("visible inside display:contents");

    page.remove();
  });

  it("fast-paths clean on-screen subtrees with cloneNode(true) without measuring descendants", () => {
    const page = document.createElement("section");
    document.body.append(page);
    setRect(page, { top: 0, bottom: 800, width: 600, height: 800 });

    const paragraph = document.createElement("p");
    const code = document.createElement("code");
    const token = document.createElement("span");
    token.textContent = "const x = 1;";
    code.append(token);
    paragraph.append(code);
    page.append(paragraph);

    setRect(paragraph, { top: 40, bottom: 80, width: 400, height: 40 });
    const codeRectSpy = vi.spyOn(code, "getBoundingClientRect");
    const tokenRectSpy = vi.spyOn(token, "getBoundingClientRect");

    const copied = copyPage(page);
    expect(copied).not.toBeNull();
    expect(codeRectSpy).not.toHaveBeenCalled();
    expect(tokenRectSpy).not.toHaveBeenCalled();
    expect(copied!.node.querySelector("code > span")?.textContent).toBe("const x = 1;");

    page.remove();
  });

  it("strips name/autofocus and preserves scroll offsets even inside on-screen ancestors", () => {
    const page = document.createElement("section");
    document.body.append(page);
    setRect(page, { top: 0, bottom: 800, width: 600, height: 800 });

    const pWithInput = document.createElement("p");
    const input = document.createElement("input");
    input.setAttribute("name", "choice");
    input.setAttribute("autofocus", "");
    pWithInput.append(input);
    setRect(pWithInput, { top: 10, bottom: 40, width: 200, height: 30 });
    setRect(input, { top: 12, bottom: 36, width: 100, height: 24 });

    const scroller = document.createElement("div");
    setRect(scroller, { top: 50, bottom: 300, width: 500, height: 250 });
    Object.defineProperty(scroller, "scrollTop", { value: 140, configurable: true });
    Object.defineProperty(scroller, "scrollLeft", { value: 20, configurable: true });

    page.append(pWithInput, scroller);

    const copied = copyPage(page);
    expect(copied).not.toBeNull();
    const copiedInput = copied!.node.querySelector("input")!;
    expect(copiedInput.hasAttribute("name")).toBe(false);
    expect(copiedInput.hasAttribute("autofocus")).toBe(false);

    const copiedScroller = copied!.node.querySelector("div")!;
    const scrollToSpy = vi.fn();
    copiedScroller.scrollTo = scrollToSpy;
    copied!.placeScrolls();
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 140, left: 20, behavior: "instant" });

    page.remove();
  });

  it("preserves scroll position of a scrolled element inside an on-screen list item", () => {
    const page = document.createElement("section");
    document.body.append(page);
    setRect(page, { top: 0, bottom: 800, width: 600, height: 800 });

    const ul = document.createElement("ul");
    const li = document.createElement("li");
    const innerScroller = document.createElement("div");
    innerScroller.textContent = "wide scrolled table inside list item";
    li.append(innerScroller);
    ul.append(li);
    page.append(ul);

    setRect(ul, { top: 20, bottom: 120, width: 500, height: 100 });
    setRect(li, { top: 20, bottom: 120, width: 500, height: 100 });
    setRect(innerScroller, { top: 24, bottom: 116, width: 480, height: 92 });
    Object.defineProperty(innerScroller, "scrollLeft", { value: 95, configurable: true });
    Object.defineProperty(innerScroller, "scrollTop", { value: 12, configurable: true });

    const copied = copyPage(page);
    expect(copied).not.toBeNull();
    const copiedInner = copied!.node.querySelector("li > div")!;
    const scrollToSpy = vi.fn();
    copiedInner.scrollTo = scrollToSpy;
    copied!.placeScrolls();
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 12, left: 95, behavior: "instant" });

    page.remove();
  });
});
