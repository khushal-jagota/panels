// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { chatMediaPreviewHref, forgetPreviews, readChatMediaPreview } from "../src/lib/chatMediaPreview";
import { prepareNextPictures } from "../src/lib/review/nextPictures";
import { card_of_text } from "../../server/tickets/logic/proposal_parts/contracts";
import FileUnavailable from "../src/components/FileUnavailable.svelte";
import FileWait from "../src/components/FileWait.svelte";
import { FILE_ANSWER_LIMIT_MS } from "../src/lib/fileWait";
import { FileLoad } from "./fixtures/fileLoad.svelte";
import { unavailableFrameFile } from "../src/lib/fileUnavailable";
import { watchFileReady } from "../src/lib/pageMove/artifactViewer.svelte";
import { watchFramePage, type FramePage } from "../src/lib/framePage";

/** What the viewer hears of a frame whose document is `page`, before and after its load event. */
async function heard(page: Record<string, unknown> | null, navigation: Record<string, unknown> = {}, later: Record<string, unknown>[] = []): Promise<(FramePage | undefined)[]> {
  let load = () => {};
  const said: FramePage[] = [];
  const frame = {
    src: "https://panels.test/files/tickets/t_1/page.html",
    contentDocument: page && { URL: "https://panels.test/files/tickets/t_1/page.html", readyState: "interactive",
      contentType: "text/html", querySelector: () => null, querySelectorAll: () => [], ...page },
    contentWindow: { innerHeight: 800, innerWidth: 1100, addEventListener: () => {}, removeEventListener: () => {}, performance: { getEntriesByType: () => [{ domContentLoadedEventEnd: 0, responseStatus: 200, ...navigation }] } },
    addEventListener: (_name: string, listener: () => void) => { load = listener; },
    removeEventListener: () => { load = () => {}; },
  };
  watchFramePage(frame as unknown as HTMLIFrameElement, (next) => said.push(next));
  const before = said[0];
  load();
  await new Promise((done) => setTimeout(done));
  expect(said.length).toBeLessThan(2);
  for (const next of later) { Object.assign(frame, { contentDocument: { ...frame.contentDocument, ...next } }); load(); load(); }
  return [before, ...(later.length ? said : [said[0]])];
}

it("shows a framed page once its text is in, and says so when the file is missing, late or never came", async () => {
  const href = "https://panels.test/files/tickets/t_1/missing%3Cfile%3E.html";
  const body = JSON.stringify({error:{code:"not_found",message:"ticket file not found",detail:{}}});
  const name = unavailableFrameFile(href, "https://panels.test", "application/json", body);
  expect(name).toBe("missing<file>.html");
  const missing = mount(FileUnavailable, { target: document.body, props: { name: name! } });
  expect(document.querySelector(".name")!.textContent).toBe("missing<file>.html");
  await unmount(missing);
  expect(unavailableFrameFile(href, "https://other.test", "application/json", body)).toBeNull();
  expect(unavailableFrameFile(href, "https://panels.test", "application/json", '{"result":true}')).toBeNull();


  // Each load gets its whole wait: a shape, the ring, and after 30 s the message.
  // Try again, and a new file in the same place, start it from the beginning.
  vi.useFakeTimers();
  document.documentElement.style.setProperty("--skeleton-delay", "1000ms");
  const drawn = () => { flushSync(); return document.querySelector("[data-file-ring]") ? "ring" : document.querySelector("[data-file-wait] b")?.textContent ?? "nothing"; };
  const file = new FileLoad();
  // The next strip must wait for this file. Leaving must keep a finished copy and cancel the rest.
  const screen = document.createElement("section");
  screen.innerHTML = '<div data-deck-item><div data-review-card></div></div>';
  document.body.append(screen);
  const wait = mount(FileWait, { target: screen.querySelector("[data-review-card]")!, props: { ...file.props, shape: "image", get load() { return file.props.load; } } });
  const first = "/files/tickets/t_abcdefgh/filed/f_123/a.jpg";
  const second = "/files/tickets/t_abcdefgh/filed/f_456/b.jpg";
  const fetchPreview = vi.fn(async (href: string, init: RequestInit) => {
    if (href.endsWith("b.jpg")) await new Promise<void>((_, reject) =>
      init.signal!.addEventListener("abort", () => reject(new Error("left"))));
    return new Response("picture", { headers: { "x-regular-staff-chat-preview": "ready" } });
  });
  vi.stubGlobal("fetch", fetchPreview);
  const leave = prepareNextPictures(screen, card_of_text(`![A](${first})\n![B](${second})`))!;
  for (const next of [() => {}, () => document.querySelector<HTMLButtonElement>("[data-file-wait] button")!.click(), () => { file.address = "other.html"; }]) {
    next();
    expect(drawn()).toBe("nothing");
    expect(document.querySelector("[data-file-wait] svg")).not.toBeNull();
    vi.advanceTimersByTime(1000);
    expect(drawn()).toBe("ring");
    expect(document.querySelector("[data-file-wait] svg")).toBeNull();
    vi.advanceTimersByTime(FILE_ANSWER_LIMIT_MS - 1000);
    expect(drawn()).toBe("No answer yet");
  }
  expect(fetchPreview).not.toHaveBeenCalled();
  await unmount(wait);
  vi.useRealTimers();
  await vi.waitFor(() => expect(fetchPreview).toHaveBeenCalledTimes(2));
  await new Promise(resolve => setTimeout(resolve, 0)); // Let the first response finish reading.
  leave();
  expect(fetchPreview.mock.calls[1]![1].signal!.aborted).toBe(true);
  const copy = await readChatMediaPreview(chatMediaPreviewHref(first)!, new AbortController().signal);
  expect(await copy?.blob.text()).toBe("picture");
  expect(fetchPreview).toHaveBeenCalledTimes(2);
  forgetPreviews();
  screen.remove();
  vi.unstubAllGlobals();

  // An opening fades in from the moment its frame is there. A file that replaces another waits for the page.
  const content = document.createElement("div");
  const opening = vi.fn(), replacing = vi.fn();
  watchFileReady(content, "html", true, opening);
  watchFileReady(content, "html", false, replacing);
  await Promise.resolve();
  expect(opening).not.toHaveBeenCalled();
  content.innerHTML = "<div><iframe data-file-preview-html></iframe></div>";
  await vi.waitFor(() => expect(opening).toHaveBeenCalledTimes(1));
  expect(replacing).not.toHaveBeenCalled();
  content.firstElementChild!.setAttribute("data-file-ready", "");
  await vi.waitFor(() => expect(replacing).toHaveBeenCalledTimes(1));

  vi.stubGlobal("window", { location: { origin: "https://panels.test", href: "https://panels.test/" } });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // A page shows when its text is in: a picture still on its way does not hold it back.
  expect(await heard({}, { domContentLoadedEventEnd: 40 })).toEqual([{ state: "ready" }, { state: "ready" }]);
  expect((await heard({ readyState: "loading" }))[0]).toBeUndefined();
  // A dead link inside the page says so too, and Back shows the page again.
  const dead = { URL: href, contentType: "application/json", body: { textContent: body } };
  expect(await heard({}, { domContentLoadedEventEnd: 40 }, [dead, { URL: "https://panels.test/files/tickets/t_1/page.html", contentType: "text/html" }]))
    .toEqual([{ state: "ready" }, { state: "ready" }, { state: "unavailable", name: "missing<file>.html" }, { state: "ready" }]);
  // It shows earlier once words or a picture stand in its first screen, with its styles there.
  const started = (at: Record<string, unknown>, more: Record<string, unknown> = {}) => {
    const words = { tagName: "P", getBoundingClientRect: () => new DOMRect(20, 40, 300, 20), checkVisibility: () => true, ...at };
    const nodes = [{ nodeType: 3, textContent: "First words", parentElement: words }];
    return heard({ readyState: "loading", body: { textContent: "First words" }, createTreeWalker: () => ({ nextNode: () => nodes.shift() ?? null }), ...more });
  };
  expect((await started({}))[0]).toEqual({ state: "ready" });
  const at = (left: number, top: number) => ({ getBoundingClientRect: () => new DOMRect(left, top, 300, 20) });
  // Below, above and beside the screen, as a "Skip to content" link stands, and hidden until the page is built.
  for (const hidden of [{ tagName: "SCRIPT" }, { checkVisibility: () => false }, at(20, 5000), at(20, -60), at(-9999, 40), at(1200, 40),
    { checkVisibility: (asked?: CheckVisibilityOptions) => !asked?.visibilityProperty }])
    expect((await started(hidden))[0]).toBeUndefined();
  expect((await started({}, { querySelectorAll: () => [{ sheet: null }] }))[0]).toBeUndefined();
  expect((await started({}, { contentType: "application/json" }))[0]).toBeUndefined();
  // A lost connection leaves the browser's own page, which is closed to Regular Staff. A page of another
  // site that a Regular Staff address led to is closed too, and is no failure.
  vi.stubGlobal("fetch", async () => ({ type: "opaqueredirect" }));
  expect(await heard(null)).toEqual([undefined, { state: "ready" }]);
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect(await heard(null)).toEqual([undefined, { state: "failed" }]);
  // The blank page a frame starts with is no answer.
  expect(await heard({ URL: "about:blank", readyState: "complete" })).toEqual([undefined, undefined]);
  // A preview that stopped answers with a line of text that says why.
  expect((await heard({ contentType: "text/plain", body: { textContent: "The preview machine stopped." } }, { domContentLoadedEventEnd: 40, responseStatus: 502 }))[0])
    .toEqual({ state: "failed", reason: "The preview machine stopped." });
  vi.unstubAllGlobals();
});
