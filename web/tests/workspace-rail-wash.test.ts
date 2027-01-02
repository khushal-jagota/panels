// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceRailWash } from "../src/lib/workspaceRailWash";

describe("workspaceRailWash", () => {
  let rafQueue: FrameRequestCallback[] = [];
  let nextRafId = 1;
  let now = 0;

  beforeEach(() => {
    rafQueue = [];
    nextRafId = 1;
    now = 0;
    document.body.innerHTML = "";
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("requestAnimationFrame", vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return nextRafId++;
    }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(Element.prototype, "animate").mockImplementation(() => ({
      cancel: vi.fn(),
      onfinish: null,
    }) as unknown as Animation);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function flushFrame(dt = 16) {
    now += dt;
    const batch = rafQueue.splice(0);
    for (const cb of batch) cb(now);
  }

  function makeRail() {
    const root = document.createElement("section");
    root.style.setProperty("--motion-wash", "300ms");
    root.style.setProperty("--motion-base", "150ms");
    root.style.setProperty("--motion-slow", "200ms");
    root.style.setProperty("--motion-move", "ease");

    const cardA = document.createElement("div");
    cardA.className = "manager-card";
    const bucketA = document.createElement("div");
    bucketA.className = "workspace-ticket-bucket";
    const rowA = document.createElement("a");
    rowA.className = "worker-row";
    rowA.setAttribute("href", "/a");
    bucketA.append(rowA);
    cardA.append(bucketA);

    const cardB = document.createElement("div");
    cardB.className = "manager-card";
    const bucketB = document.createElement("div");
    bucketB.className = "workspace-ticket-bucket";
    const rowB = document.createElement("a");
    rowB.className = "worker-row";
    rowB.setAttribute("href", "/b");
    bucketB.append(rowB);
    cardB.append(bucketB);

    root.append(cardA, cardB);
    document.body.append(root);

    const rects = new Map<Element, DOMRect>([
      [rowA, new DOMRect(0, 10, 200, 30)],
      [rowB, new DOMRect(0, 50, 200, 30)],
    ]);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return rects.get(this) ?? new DOMRect(0, 0, 200, 100);
    });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    });

    return { root, cardA, cardB, rowA, rowB };
  }

  it("runs only a single rAF frame on aria-current switch with no motion busy", async () => {
    const { root, rowA, rowB } = makeRail();
    rowA.setAttribute("aria-current", "page");
    const wash = workspaceRailWash(root);

    // Initial mount schedules 1 frame and stops
    expect(rafQueue).toHaveLength(1);
    flushFrame();
    expect(rafQueue).toHaveLength(0);

    // Switching selection between cards (cross-group fadeOut/fadeIn, no motion busy) runs 1 frame and stops
    rowA.removeAttribute("aria-current");
    rowB.setAttribute("aria-current", "page");
    await Promise.resolve(); // let MutationObserver fire
    expect(rafQueue).toHaveLength(1);
    flushFrame();
    expect(rafQueue).toHaveLength(0);

    wash.destroy();
  });

  it("keeps rAF loop running while data-rail-motion-busy is set and stops once cleared", async () => {
    const { root, rowA } = makeRail();
    rowA.setAttribute("aria-current", "page");
    const wash = workspaceRailWash(root);
    flushFrame();
    expect(rafQueue).toHaveLength(0);

    root.setAttribute("data-rail-motion-busy", "");
    await Promise.resolve();
    expect(rafQueue).toHaveLength(1);
    flushFrame();
    expect(rafQueue).toHaveLength(1);
    flushFrame();
    expect(rafQueue).toHaveLength(1);

    root.removeAttribute("data-rail-motion-busy");
    flushFrame();
    expect(rafQueue).toHaveLength(0);

    wash.destroy();
  });

  it("avoids redundant borderRadius writes and getComputedStyle calls on stationary rows", async () => {
    const { root, cardA, rowA } = makeRail();
    rowA.setAttribute("aria-current", "page");
    const wash = workspaceRailWash(root);
    flushFrame();

    const itemWash = cardA.querySelector<HTMLElement>(".rail-wash--item")!;
    let styleMutations = 0;
    const styleObserver = new MutationObserver(() => { styleMutations += 1; });
    styleObserver.observe(itemWash, { attributes: true, attributeFilter: ["style"] });

    // Trigger a scroll so follow() runs decorate() again on the same unchanged box
    root.dispatchEvent(new Event("scroll"));
    const computedSpy = vi.spyOn(window, "getComputedStyle");
    flushFrame();
    await Promise.resolve();

    expect(styleMutations).toBe(0);
    expect(computedSpy).not.toHaveBeenCalled();

    styleObserver.disconnect();
    wash.destroy();
  });
});
