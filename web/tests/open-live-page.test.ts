// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { createSubscriber } from "svelte/reactivity";
import { expect, it, vi } from "vitest";
import type { ViewerTarget } from "../src/lib/filePreview";
import ManagerFrame from "../src/components/ManagerFrame.svelte";
import LivePage from "../src/components/proposalCard/LivePage.svelte";

// Risk: the open button of HTML shows it in another place than a link does, or loads it again, so that
// what the person did in it is lost. Safari loads a frame again when it moves in the document. Gap: no other test presses that button.
it("opens HTML in the file viewer as the same page, and gives it back", async () => {
  vi.spyOn(Animation.prototype, "cancel").mockImplementation(() => {});
  vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([]);
  const text = createRawSnippet(() => ({
    render: () => "<div></div>",
    setup(target) {
      const page = mount(LivePage, { target, props: { id: "chat:1", html: "<input name=fern>", name: "Ferns" } });
      return () => void unmount(page);
    }
  }));
  // The page around it holds the open file, as its address does in the app.
  let openedFile: ViewerTarget | null = null, changed = () => {};
  const follow = createSubscriber((update) => { changed = update; });
  const screen = mount(ManagerFrame, { target: document.body, props: {
    children: text, conversation: createRawSnippet(() => ({ render: () => "<div></div>" })),
    get openedFile() { follow(); return openedFile; },
    onOpenFile: (file: ViewerTarget | null) => { openedFile = file; changed(); }
  } });
  try {
    const frame = await vi.waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>("[data-live-page] iframe");
      expect(found).not.toBeNull();
      return found!;
    }, 3000);
    const press = () => { document.querySelector<HTMLElement>("[data-live-page] .sp-label button")!.click(); flushSync(); };
    const viewer = () => document.querySelector("[data-ticket-artifact]");
    const home = frame.closest("[data-live-page]");
    const isShown = () => frame.closest("[data-in-viewer]") !== null;
    const moves: Node[] = [];
    const watch = new MutationObserver((records) => moves.push(...records.flatMap(({ removedNodes }) => [...removedNodes])));
    watch.observe(document.body, { childList: true, subtree: true });

    press();
    expect([viewer() !== null, isShown()]).toEqual([true, true]);
    expect(viewer()!.querySelector("[data-ticket-artifact-page]")!.textContent).toContain("Ferns");
    const save = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:page");
    viewer()!.querySelector<HTMLElement>("[download]")!.click();
    expect((await (save.mock.calls[0][0] as Blob).text()).trim()).toBe("<input name=fern>");
    save.mockRestore();
    expect(document.querySelector("[popover]")).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(viewer()).toBeNull());
    expect(isShown()).toBe(false);

    press();
    expect([viewer() !== null, isShown()]).toEqual([true, true]);
    document.querySelector<HTMLElement>("[data-ticket-artifact-close]")!.click();
    await vi.waitFor(() => expect(viewer()).toBeNull());
    expect(isShown()).toBe(false);
    expect(home!.contains(frame)).toBe(true);
    expect(moves.some((node) => node.contains(frame))).toBe(false);
    watch.disconnect();
  } finally {
    await unmount(screen);
  }
});
