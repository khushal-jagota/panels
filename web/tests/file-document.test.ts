// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { mount, unmount } from "svelte";
import FileDocument from "../src/components/FileDocument.svelte";

it("shows a file from chat that holds a script as text, and never runs it", async () => {
  const source = '<script>window.ran = true</script><img src="x" onerror="window.ran = true">';
  // happy-dom rejects a promise that nobody holds when a transition ends early.
  vi.spyOn(Animation.prototype, "cancel").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => new Response(source, { headers: { "content-type": "application/octet-stream" } }));
  // happy-dom reports nothing as visible.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(readonly tell: (entries: unknown[]) => void) {}
    observe(target: Element) { this.tell([{ target, isIntersecting: true, intersectionRatio: 1 }]); }
    unobserve() {}
    disconnect() {}
  });
  try {
    for (const fileName of ["page.html", "settings.yaml", "table.csv"]) {
      const target = { kind: "conversation-file", href: "/api/conversation/conversations/c-1/files/f_1", fileName } as const;
      const shown = mount(FileDocument, { target: document.body, props: { target, retainWhileSelected: true } });
      await vi.waitFor(() => expect(document.querySelector("[data-file-text]")?.textContent).toBe(source));
      expect(document.querySelector("script, iframe, img")).toBeNull();
      await unmount(shown);
    }
    expect(window).not.toHaveProperty("ran");
  } finally {
    vi.unstubAllGlobals();
  }
});
