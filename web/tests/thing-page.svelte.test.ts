// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importSettled } from "../src/lib/lazyViews";
import { handInThings, type ThingAddress, type ThingState } from "../src/lib/things";
import Below from "./fixtures/things/Below.svelte";
import RightButton from "./fixtures/things/RightButton.svelte";
import RightPanel from "./fixtures/things/RightPanel.svelte";
import ThingPageInApp from "./fixtures/things/ThingPageInApp.svelte";

let states: Record<string, ThingState>;
let answers: Promise<void>;
let page: Record<string, unknown> | null = null;
let client: QueryClient;
const traverseTo = vi.fn(() => ({ committed: Promise.resolve(), finished: Promise.resolve() }));
const find = <E extends HTMLElement>(query: string) => document.querySelector<E>(query);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }));
  answers = Promise.resolve();
  states = { "event:ev_1": { is: "there", name: "Lunch", line: "" }, "ticket:t_00000001": { is: "there", name: "Paint the door", line: "" } };
  handInThings({
    screens: { event: { name: "event", view: () => import("./fixtures/things/NoteView.svelte") }, ticket: { no: "It has a page" }, page: { no: "Not here" }, list: { no: "Not here" } },
    describe: ({ kind, id }) => ({ queryKey: ["thing", kind, id], queryFn: async (): Promise<ThingState> => { await answers; return states[`${kind}:${id}`] ?? { is: "gone" }; } }),
    right: { button: RightButton, panel: RightPanel },
    below: Below,
  });
});
afterEach(async () => { if (page) await unmount(page); page = null; document.body.innerHTML = ""; });

function cameFrom(hash: string | null): void {
  const entries = [...hash === null ? [] : [{ key: "before", index: 0, url: `http://home.example/${hash}` }], { key: "now", index: hash === null ? 0 : 1, url: location.href }];
  vi.stubGlobal("navigation", { entries: () => entries, currentEntry: entries.at(-1), traverseTo });
}
function open(part: string | null = null) {
  const props = $state({ client, address: { kind: "event", id: "ev_1", part } as ThingAddress & { kind: "event" } });
  page = mount(ThingPageInApp, { target: document.body, props });
  flushSync();
  return props;
}

// Risk: Back says a wrong place, or the wrong page opens.
it("names the page before this one and goes there, and shows no Back in a new tab", async () => {
  cameFrom("#/workspace/t_00000001");
  open();
  await expect.poll(() => find("[data-thing-back]")?.getAttribute("aria-label")).toBe("Back to Paint the door");
  find("[data-thing-back]")!.click();
  expect(traverseTo).toHaveBeenCalledWith("before");
  await unmount(page!);
  cameFrom(null);
  open();
  expect(find("[data-thing-back]")).toBeNull();
});

// Risk: a click on another day of a series, or on an older state, draws the view again and loses typed words.
it("keeps the view while its part, the older state and the place on the right change", async () => {
  cameFrom(null);
  const props = open();
  await expect.poll(() => find("[data-note]")?.dataset.note).toBe("ev_1");
  const words = find<HTMLInputElement>("[data-note] input")!;
  words.value = "half a sen";
  expect(find("[data-from-view]")).not.toBeNull();
  expect(find("[data-below]")).not.toBeNull();
  expect(find("[data-show-older]")).toBeNull();
  find("[data-right-button]")!.click(); flushSync();
  find("[data-show-older]")!.click(); flushSync();
  expect(find("[data-note]")!.dataset.version).toBe("7");
  expect(words.readOnly).toBe(true);
  find("[data-right-button]")!.click();
  props.address = { ...props.address, part: "quiet" }; flushSync();
  expect(find("[data-note]")!.dataset).toMatchObject({ part: "quiet" });
  expect(find("[data-note]")!.dataset.version).toBeUndefined();
  expect(find("[data-note] input")).toBe(words);
  expect(words.value).toBe("half a sen");
  expect(words.readOnly).toBe(false);
  expect(find("[data-below]")).toBeNull();
});

// Risk: a person writes into a thing that is in the Bin, or looks at an empty page of one that is gone.
it("says that a thing is in the Bin and puts it back, and says that one is gone", async () => {
  cameFrom(null);
  const putBack = vi.fn(async () => { states["event:ev_1"] = { is: "there", name: "Lunch", line: "" }; await client.invalidateQueries(); });
  states["event:ev_1"] = { is: "in_bin", name: "Lunch", line: "", putBack };
  open();
  await expect.poll(() => find("[data-thing-in-bin]")?.textContent).toContain("This event is in the Bin.");
  await expect.poll(() => find<HTMLInputElement>("[data-note] input")?.readOnly).toBe(true);
  find("[data-thing-in-bin] button")!.click();
  await expect.poll(() => find("[data-thing-in-bin]")).toBeNull();
  expect(find<HTMLInputElement>("[data-note] input")!.readOnly).toBe(false);
  find("[data-right-button]")!.click(); flushSync();
  delete states["event:ev_1"];
  await client.invalidateQueries();
  await expect.poll(() => find("[data-thing-gone]")?.textContent).toBe("This event is not here any more.");
  expect(find("[data-note]")).toBeNull();
  expect(find("[data-show-older]")).toBeNull();
});

// Risk: the code of the view is there before the home answers, and a person types words that are then lost.
it.each<ThingState["is"]>(["there", "in_bin", "gone"])("takes no words before the home answers that the thing is %s", async (is) => {
  cameFrom(null);
  let answer = () => {};
  answers = new Promise((resolve) => { answer = resolve; });
  if (is === "in_bin") states["event:ev_1"] = { is, name: "Lunch", line: "", putBack: async () => {} };
  if (is === "gone") delete states["event:ev_1"];
  open();
  await expect.poll(() => importSettled("thing:event")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 50)); flushSync();
  expect(find(".thing-scroll [aria-busy='true']")).not.toBeNull();
  for (const part of ["[data-note]", "[data-below]", "[data-thing-gone]", "[data-thing-in-bin]"]) expect(find(part)).toBeNull();
  answer();
  if (is === "gone") await expect.poll(() => find("[data-thing-gone]")).not.toBeNull();
  else await expect.poll(() => find<HTMLInputElement>("[data-note] input")?.readOnly, { timeout: 3000 }).toBe(is === "in_bin");
  expect(find("[data-note]") === null).toBe(is === "gone");
  expect(find("[data-below]") === null).toBe(is === "gone");
});
