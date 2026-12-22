import { expect, it, vi } from "vitest";
import { render } from "svelte/server";
import FileUnavailable from "../src/components/FileUnavailable.svelte";
import { unavailableFrameFile } from "../src/lib/fileUnavailable";
import { watchFramePage, type FramePage } from "../src/lib/framePage";

/** What the viewer hears of a frame whose document is `page`, before and after its load event. */
function heard(page: Record<string, unknown> | null, navigation: Record<string, unknown> = {}): (FramePage | undefined)[] {
  let load = () => {};
  const said: FramePage[] = [];
  const frame = {
    src: "https://panels.test/files/tickets/t_1/page.html",
    contentDocument: page && { URL: "https://panels.test/files/tickets/t_1/page.html", readyState: "interactive",
      contentType: "text/html", querySelector: () => null, querySelectorAll: () => [], ...page },
    contentWindow: { performance: { getEntriesByType: () => [{ domContentLoadedEventEnd: 0, responseStatus: 200, ...navigation }] } },
    addEventListener: (_name: string, listener: () => void) => { load = listener; },
    removeEventListener: () => { load = () => {}; },
  };
  watchFramePage(frame as unknown as HTMLIFrameElement, (next) => said.push(next));
  const before = said[0];
  load();
  expect(said.length).toBeLessThan(2);
  return [before, said[0]];
}

it("shows a framed page once its text is in, and says so when the file is missing or never came", () => {
  const href = "https://panels.test/files/tickets/t_1/missing%3Cfile%3E.html";
  const body = JSON.stringify({error:{code:"not_found",message:"ticket file not found",detail:{}}});
  const name = unavailableFrameFile(href, "https://panels.test", "application/json", body);
  expect(name).toBe("missing<file>.html");
  const html = render(FileUnavailable, {props:{name:name!}}).body;
  expect(html).toContain("missing&lt;file>.html");
  expect(unavailableFrameFile(href, "https://other.test", "application/json", body)).toBeNull();
  expect(unavailableFrameFile(href, "https://panels.test", "application/json", '{"result":true}')).toBeNull();

  vi.stubGlobal("window", { location: { origin: "https://panels.test", href: "https://panels.test/" } });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // A page shows when its text is in: a picture still on its way does not hold it back.
  expect(heard({}, { domContentLoadedEventEnd: 40 })).toEqual([{ state: "ready" }, { state: "ready" }]);
  expect(heard({ readyState: "loading" })[0]).toBeUndefined();
  // A lost connection leaves the browser's own page, which is closed to Panels.
  expect(heard(null)).toEqual([undefined, { state: "failed" }]);
  // The blank page a frame starts with is no answer.
  expect(heard({ URL: "about:blank", readyState: "complete" })).toEqual([undefined, undefined]);
  // A preview that stopped answers with a line of text that says why.
  expect(heard({ contentType: "text/plain", body: { textContent: "The preview machine stopped." } }, { domContentLoadedEventEnd: 40, responseStatus: 502 })[0])
    .toEqual({ state: "failed", reason: "The preview machine stopped." });
  vi.unstubAllGlobals();
});
