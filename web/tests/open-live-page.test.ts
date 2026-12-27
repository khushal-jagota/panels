// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import ManagerFrame from "../src/components/ManagerFrame.svelte";
import LivePage from "../src/components/proposalCard/LivePage.svelte";

// Risk: the open button of HTML shows it in another place than a link does, or loads it again, so that
// what the person did in it is lost. Gap: no other test presses that button.
it("opens HTML in the file viewer as the same page, and gives it back", async () => {
  // happy-dom has no such move. It takes only elements that are in the document, as a browser does.
  Element.prototype.moveBefore = function (node: Node, child: Node | null) {
    if (!this.isConnected || !node.isConnected) throw new DOMException("The page left the document.");
    this.insertBefore(node, child);
  };
  vi.spyOn(Animation.prototype, "cancel").mockImplementation(() => {});
  vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([]);
  const text = createRawSnippet(() => ({
    render: () => "<div></div>",
    setup(target) {
      const page = mount(LivePage, { target, props: { id: "chat:1", html: "<input name=fern>", name: "Ferns" } });
      return () => void unmount(page);
    }
  }));
  const screen = mount(ManagerFrame, { target: document.body, props: { children: text, conversation: createRawSnippet(() => ({ render: () => "<div></div>" })) } });
  try {
    const frame = await vi.waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>("[data-live-page] iframe");
      expect(found).not.toBeNull();
      return found!;
    }, 3000);
    const press = () => { document.querySelector<HTMLElement>("[data-live-page] .sp-label button")!.click(); flushSync(); };
    const viewer = () => document.querySelector("[data-ticket-artifact]");

    press();
    expect(viewer()?.contains(frame)).toBe(true);
    expect(viewer()!.querySelector("[data-ticket-artifact-page]")!.textContent).toContain("Ferns");
    expect(document.querySelector("[popover]")).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(viewer()).toBeNull());
    expect(document.querySelector("[data-live-page] iframe")).toBe(frame);

    press();
    expect(viewer()?.contains(frame)).toBe(true);
    document.querySelector<HTMLElement>("[data-ticket-artifact-close]")!.click();
    await vi.waitFor(() => expect(viewer()).toBeNull());
    expect(document.querySelector("[data-live-page] iframe")).toBe(frame);
  } finally {
    await unmount(screen);
  }
});
