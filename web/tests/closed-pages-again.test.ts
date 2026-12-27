// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { filedHtml, forgetHtml, HtmlRead, isClosedPage } from "../src/lib/proposalCard/filedHtml";
import { queueHtml } from "../src/lib/proposalCard/htmlQueue";

let answer = { closed: false, html: "open" };
let onRead = () => {};
vi.mock("../src/lib/api", () => ({
  fetchJson: async (path: string) => {
    const from = Number(path.split("=").at(-1));
    const { closed, html } = answer;
    const piece = html.slice(from, from + 3);
    onRead();
    return { base64: btoa(piece), size: html.length, version: "1", ...(closed && { closed }) };
  },
}));

// Risk: a page that the window holds, reads or keeps in the queue has the access from before a change.
// Gap: the queue test has no change, and the browser test opens each page after it.
it("each page follows a change of the access, also in the middle of its way to the screen", async () => {
  const change = (closed: boolean) => { answer = { closed, html: closed ? "closed" : "open" }; forgetHtml(); };
  expect(await filedHtml("held")).toBe("open");
  const waits = new HtmlRead("held");
  expect(waits.html).toBe("open");
  change(true);
  expect(waits.html).toBeNull();
  expect(await filedHtml("held")).toBe("closed");
  expect(isClosedPage("held")).toBe(true);
  // Another change does not take the mark from a page that is still on the screen.
  forgetHtml();
  expect(isClosedPage("held")).toBe(true);

  // The change comes between two parts.
  change(false);
  onRead = () => { onRead = () => {}; change(true); };
  expect(await filedHtml("parts")).toBe("closed");
  expect(isClosedPage("parts")).toBe(true);

  // The change comes while the page waits for a quiet moment.
  change(false);
  dispatchEvent(new Event("keydown"));
  const shown = new Promise<string | null>((resolve, reject) => {
    queueHtml({ address: "queued", element: () => document.body, fail: reject,
      show: async (html) => { resolve(html); } });
  });
  dispatchEvent(new Event("keydown"));
  setTimeout(() => { dispatchEvent(new Event("keydown")); change(true); }, 150);
  expect(await shown).toBe("closed");
  expect(isClosedPage("queued")).toBe(true);
});
