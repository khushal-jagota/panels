// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { startPagesAhead } from "../src/lib/pagesAhead";

const page = (name: string) => `/files/tickets/t_abc12345/artifacts/${name}.html`;
const link = (name: string) => `<a href="${page(name)}">${name}</a>`;
type Read = { url: string; signal: AbortSignal; finish(): void };
let reads: Read[] = [];
let stop = () => {};
const running = () => reads.filter((read) => !read.signal.aborted).map((read) => read.url);
const find = (name: string) => document.querySelector<HTMLElement>(`a[href="${page(name)}"]`)!;

/** Every link counts as on the screen, and each page has the size that its name gives. */
function open(html: string): void {
  reads = [];
  document.body.innerHTML = html;
  vi.stubGlobal("location", new URL("panels://app/"));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(readonly tell: (entries: unknown[]) => void) {}
    observe(target: Element) { this.tell([{ target, isIntersecting: true }]); }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("fetch", async (url: string, { signal }: { signal: AbortSignal }) => {
    let finish = () => {};
    const body = new ReadableStream({ start(controller) { finish = () => controller.close(); signal.addEventListener("abort", () => controller.error(signal.reason)); } });
    reads.push({ url, signal, finish });
    return new Response(body, { headers: { "x-panels-file-bytes": url.includes("large") ? "5000001" : "3000000" } });
  });
  vi.useFakeTimers();
  stop = startPagesAhead();
}
afterEach(() => { stop(); vi.useRealTimers(); document.body.innerHTML = ""; });

it("loads the likely pages one at a time, and a large or other page only under the pointer", async () => {
  open(`<section data-artifact-origin="proposal">${link("large")}${link("first")}${link("second")}</section>
    <div data-conversation-thread><p data-conversation-row="agent_message">${link("old")}</p><p data-conversation-row="agent_message">${link("newest")}</p></div>`);
  await vi.advanceTimersByTimeAsync(10);
  expect(running()).toEqual([page("first")]);
  for (const name of ["first", "second", "newest"]) {
    expect(running().at(-1)).toBe(page(name));
    reads.at(-1)!.finish();
    await vi.advanceTimersByTimeAsync(10);
  }
  expect(running()).toHaveLength(3);
  // The pointer can reach a large page before its size is known, so this link is new.
  document.querySelector("section")!.insertAdjacentHTML("beforeend", link("large-new"));
  for (const name of ["old", "large", "large-new"]) {
    find(name).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(199);
    expect(running()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(10);
    expect(running().at(-1)).toBe(page(name));
    find(name).dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
    await vi.advanceTimersByTimeAsync(10);
    expect(running()).toHaveLength(3);
  }
});

it("leaves the line to a message, and goes on for the page that a click opens", async () => {
  open(`<section data-artifact-origin="proposal">${link("plan")}</section><textarea></textarea>`);
  await vi.advanceTimersByTimeAsync(10);
  const box = document.querySelector("textarea")!;
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  box.value = "a";
  expect(running()).toEqual([]);
  // A text that stands ready goes out with one press.
  await vi.advanceTimersByTimeAsync(5_000);
  expect(running()).toEqual([]);
  box.value = "";
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.advanceTimersByTimeAsync(999);
  expect(running()).toEqual([]);
  await vi.advanceTimersByTimeAsync(10);
  expect(running()).toEqual([page("plan")]);

  find("plan").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  document.body.insertAdjacentHTML("beforeend", "<aside data-ticket-artifact></aside>");
  await vi.advanceTimersByTimeAsync(500);
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
  expect(running()).toEqual([page("plan")]);
  document.querySelector("aside")!.remove();
  await vi.advanceTimersByTimeAsync(500);
  expect(running()).toEqual([]);
});
