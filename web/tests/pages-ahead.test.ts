// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { startPagesAhead } from "../src/lib/pagesAhead";

const page = (name: string) => `/files/tickets/t_abc12345/artifacts/${name}.html`;
const link = (name: string) => `<a href="${page(name)}">${name}</a>`;
const proposal = (links: string) => `<section data-artifact-origin="proposal">${links}</section>`;
type Read = { url: string; signal: AbortSignal; finish(): void };
let reads: Read[] = [];
let stop = () => {};
let serverAway = false;
const running = () => reads.filter((read) => !read.signal.aborted).map((read) => read.url);
const find = (name: string) => document.querySelector<HTMLElement>(`a[href="${page(name)}"]`)!;

/** Every link counts as on the screen, and each page has the size that its name gives. */
function open(html: string, address = "panels://app/"): void {
  reads = [];
  document.body.innerHTML = html;
  vi.stubGlobal("location", new URL(address));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(readonly tell: (entries: unknown[]) => void) {}
    observe(target: Element) { this.tell([{ target, isIntersecting: true }]); }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("fetch", async (url: string, { signal }: { signal: AbortSignal }) => {
    let finish = () => {};
    if (serverAway) { reads.push({ url, signal, finish }); throw new TypeError("Failed to fetch"); }
    const body = new ReadableStream({ start(controller) { finish = () => controller.close(); signal.addEventListener("abort", () => controller.error(signal.reason)); } });
    reads.push({ url, signal, finish });
    return new Response(body, { headers: { "x-regular-staff-file-bytes": url.includes("large") ? "5000001" : "3000000" } });
  });
  vi.useFakeTimers();
  stop = startPagesAhead();
}
afterEach(() => { stop(); vi.useRealTimers(); document.body.innerHTML = ""; serverAway = false; });
const pointer = (type: string, on: Element, init: PointerEventInit = {}) => on.dispatchEvent(new PointerEvent(type, { bubbles: true, ...init }));
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it("loads the likely pages one at a time, and a large or other page only under the pointer", async () => {
  open(`${proposal(link("large") + link("first") + link("second"))}
    <div data-conversation-thread><p data-conversation-row="agent_message">${link("old")}</p><p data-conversation-row="agent_message">${link("newest")}</p></div>`);
  await wait(10);
  expect(running()).toEqual([page("first")]);
  for (const name of ["first", "second", "newest"]) {
    expect(running().at(-1)).toBe(page(name));
    reads.at(-1)!.finish();
    await wait(10);
  }
  expect(running()).toHaveLength(3);
  // The pointer can reach a large page before its size is known, so this link is new.
  document.querySelector("section")!.insertAdjacentHTML("beforeend", link("large-new"));
  for (const name of ["old", "large", "large-new"]) {
    pointer("pointermove", find(name));
    await wait(199);
    expect(running()).toHaveLength(3);
    await wait(10);
    expect(running().at(-1)).toBe(page(name));
    pointer("pointerout", find(name), { relatedTarget: document.body });
    await wait(10);
    expect(running()).toHaveLength(3);
  }

  // With the server away, only a pointer that comes back asks again.
  stop();
  serverAway = true;
  open(proposal(link("plan")));
  await wait(5_000);
  expect(reads).toHaveLength(1);
  pointer("pointermove", find("plan"));
  await wait(5_000);
  expect(reads).toHaveLength(2);
  serverAway = false;
  pointer("pointerout", find("plan"), { relatedTarget: document.body });
  pointer("pointermove", find("plan"));
  await wait(5_000);
  expect(reads).toHaveLength(3);

  stop();
  open(proposal(link("plan")), "https://panels.test/");
  pointer("pointermove", find("plan"));
  await wait(5_000);
  expect(reads).toEqual([]);
});

it("leaves the line to a message, and goes on for the page that a click opens", async () => {
  open(`${proposal(link("plan"))}<textarea></textarea>`);
  await wait(10);
  const box = document.querySelector("textarea")!;
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  box.value = "a";
  expect(running()).toEqual([]);
  // A text that stands ready goes out with one press.
  await wait(5_000);
  expect(running()).toEqual([]);
  box.value = "";
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(999);
  expect(running()).toEqual([]);
  await wait(10);
  expect(running()).toEqual([page("plan")]);

  // Only the plain press that opens the page keeps its load. Here the viewer shows another page.
  document.body.insertAdjacentHTML("beforeend", `<div>${link("large")}</div><aside data-ticket-artifact></aside>`);
  const viewer = document.querySelector("aside")!;
  for (const press of [{ button: 2 }, { button: 1 }, { ctrlKey: true }, {}]) {
    pointer("pointermove", find("large"));
    await wait(1_300);
    expect(running()).toEqual([page("large")]);
    pointer("pointerdown", find("large"), press);
    pointer("pointerout", find("large"), { relatedTarget: document.body });
    await wait(1_000);
    expect(running()).toEqual([]);
  }

  // A pointer that lies still loads once, not again at each pause.
  pointer("pointermove", find("large"));
  await wait(300);
  const starts = reads.length;
  for (let pause = 0; pause < 4; pause += 1) {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    await wait(1_300);
    expect(running()).toEqual([]);
  }
  expect(reads).toHaveLength(starts);

  viewer.remove();
  await wait(500);
  expect(running()).toEqual([page("plan")]);
  pointer("pointerdown", find("plan"));
  document.body.append(viewer);
  // happy-dom resolves the address of a frame against another page.
  Object.defineProperty(viewer.appendChild(document.createElement("iframe")), "src", { value: page("plan") });
  await wait(5_000);
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
  expect(running()).toEqual([page("plan")]);
  viewer.remove();
  await wait(500);
  expect(running()).toEqual([]);
});
