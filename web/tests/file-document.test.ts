// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { mount, unmount } from "svelte";
import FileDocument from "../src/components/FileDocument.svelte";
import type { FilePreviewTarget } from "../src/lib/filePreview";

const LIMIT = 256 * 1024;
const inChat = (fileName: string) => ({ kind: "conversation-file", href: "/api/conversation/conversations/c-1/files/f_1", fileName }) as const;
const onTicket = (path: string) => ({ kind: "ticket-file", ticketId: "t_abc12345", path }) as const;

it("shows a file as text without running it, and reads no more than 256 KB of it", async () => {
  // happy-dom rejects a promise that nobody holds, or loses the effect, when a transition ends early.
  vi.spyOn(Animation.prototype, "cancel").mockImplementation(() => {});
  vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([]);
  // happy-dom reports nothing as visible.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(readonly tell: (entries: unknown[]) => void) {}
    observe(target: Element) { this.tell([{ target, isIntersecting: true, intersectionRatio: 1 }]); }
    unobserve() {}
    disconnect() {}
  });
  async function shown(target: FilePreviewTarget, body: BodyInit): Promise<{ text: string; cut: boolean }> {
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-type": "application/octet-stream" } }));
    const document_ = mount(FileDocument, { target: document.body, props: { target, retainWhileSelected: true } });
    const text = await vi.waitFor(() => {
      const node = document.querySelector("[data-file-text], [data-file-preview-markdown]");
      expect(node).not.toBeNull();
      return node!.textContent!;
    });
    expect(document.querySelector("script, iframe, img")).toBeNull();
    const cut = document.querySelector("[data-file-cut]") !== null;
    await unmount(document_);
    return { text, cut };
  }
  try {
    const script = '<script>window.ran = true</script><img src="x" onerror="window.ran = true">';
    for (const fileName of ["page.html", "settings.yaml", "table.csv"])
      expect(await shown(inChat(fileName), script)).toEqual({ text: script, cut: false });
    expect(window).not.toHaveProperty("ran");

    const whole = "a".repeat(LIMIT);
    expect(await shown(onTicket("whole.log"), whole)).toEqual({ text: whole, cut: false });
    // The last character has two bytes, and only the first one fits.
    expect(await shown(onTicket("split.log"), "a".repeat(LIMIT - 1) + "é")).toEqual({ text: "a".repeat(LIMIT - 1), cut: true });

    // 256 MB in pieces of 64 KB: the read stops just after the limit and cancels the rest.
    for (const target of [onTicket("huge.log"), inChat("huge.json"), inChat("huge.csv"), inChat("huge.md")]) {
      let pieces = 0;
      const cancelled = vi.fn();
      const huge = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (++pieces > 4096) controller.close();
          else controller.enqueue(new Uint8Array(64 * 1024).fill(97));
        },
        cancel: cancelled
      });
      expect((await shown(target, huge)).cut).toBe(true);
      expect(cancelled).toHaveBeenCalledOnce();
      expect(pieces).toBeLessThan(8);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
