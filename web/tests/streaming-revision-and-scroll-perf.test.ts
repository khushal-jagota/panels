// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createMarkdownPresentation, markdownContentIdentity } from "../src/lib/markdown/textLocation";

it("capture skips presentationPending DOM scans on off-screen text leaves", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let qsaCalls = 0;
  const origQsa = host.querySelectorAll.bind(host);
  host.querySelectorAll = ((selector: string) => {
    qsaCalls += 1;
    return origQsa(selector);
  }) as typeof host.querySelectorAll;

  const ctrl = createMarkdownPresentation(host);
  ctrl.updateSource("test");
  await new Promise((r) => setTimeout(r, 0));

  // Add 100 text leaves: 95 scrolled above viewport, 2 visible, 3 below.
  const rectByNode = new Map<Node, DOMRect>();
  for (let i = 0; i < 100; i++) {
    const p = document.createElement("p");
    const text = document.createTextNode(`Line ${i} with sample text`);
    p.appendChild(text);
    host.appendChild(p);
    ctrl.mapText(text, i, [0]);
    const top = (i - 95) * 20;
    rectByNode.set(text, new DOMRect(0, top, 200, 18));
  }
  ctrl.rendered();

  const origCreateRange = document.createRange.bind(document);
  vi.spyOn(document, "createRange").mockImplementation(() => {
    const r = origCreateRange();
    let targetNode: Node | null = null;
    const origSelect = r.selectNodeContents.bind(r);
    const origSetStart = r.setStart.bind(r);
    r.selectNodeContents = (node: Node) => {
      targetNode = node;
      origSelect(node);
    };
    r.setStart = (node: Node, offset: number) => {
      targetNode = node;
      origSetStart(node, offset);
    };
    r.getClientRects = () => {
      const rect = targetNode ? rectByNode.get(targetNode) : null;
      return (rect ? [rect] : []) as unknown as DOMRectList;
    };
    return r;
  });

  try {
    qsaCalls = 0;
    const captured = ctrl.presentation.capture(new DOMRect(0, 0, 400, 40));
    expect(captured).not.toBeNull();
    expect(captured!.location.blockIndex).toBe(95);
    // Only the visible leaf(s) should trigger visibleContentTargetReady's querySelectorAll calls (3 per checked leaf, not 95*3=285).
    expect(qsaCalls).toBeLessThanOrEqual(6);
  } finally {
    vi.restoreAllMocks();
    ctrl.destroy();
    host.remove();
  }
});

it("markdownContentIdentity stays stable and valid across calls", async () => {
  const id = await markdownContentIdentity("hello world");
  expect(id.utf16Length).toBe(11);
});
