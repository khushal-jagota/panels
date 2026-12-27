// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/svelte-query";
import { mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CATALOG_PAGE_SIZE, CATALOG_ROW_HEIGHT } from "../src/lib/catalogs/config";
import HistoryPicker from "./fixtures/HistoryPicker.svelte";

const PAST = 240;
const VISIBLE_ROWS = 8;
/** Answers for these offsets wait until the test lets them go. */
let held: Map<number, () => void>;
let hold: (offset: number) => boolean;
let picker: ReturnType<typeof mount>;
const list = () => document.querySelector<HTMLElement>('[role="listbox"]')!;

/** happy-dom has no layout. Each row is as high as the catalog says and stands at its `aria-posinset`. */
function visibleRows(): string[] {
  const first = Math.round(list().scrollTop / CATALOG_ROW_HEIGHT);
  return Array.from({ length: VISIBLE_ROWS }, (_, index) =>
    list().querySelector(`[aria-posinset="${first + index + 1}"]`)?.getAttribute("data-listbox-picker-value") ?? "grey");
}
const past = (first: number) => Array.from({ length: VISIBLE_ROWS }, (_, index) => `past-${first + index}`);
const top = ["__current__", ...past(0).slice(0, -1)];
const end = past(PAST - VISIBLE_ROWS);
function scrollToRow(row: number): void {
  list().scrollTop = row * CATALOG_ROW_HEIGHT;
  list().dispatchEvent(new Event("scroll"));
}
const press = (key: string) => list().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
const settled = () => new Promise((done) => setTimeout(done, 40));

beforeEach(async () => {
  held = new Map();
  hold = () => false;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    const offset = Number(new URL(path, "http://home.test").searchParams.get("offset"));
    if (hold(offset)) await new Promise<void>((go) => held.set(offset, go));
    const entries = Array.from({ length: Math.min(CATALOG_PAGE_SIZE, PAST - offset) }, (_, index) =>
      ({ conversation_id: `past-${offset + index}`, created_at: 0, label: `Past ${offset + index}` }));
    return Response.json({ revision: "1", offset, total: PAST, active_index: null, entries });
  }));
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    const row = Number(this.getAttribute("aria-posinset")) - 1;
    const first = list().scrollTop / CATALOG_ROW_HEIGHT;
    const next = Math.min(row, Math.max(first, row - VISIBLE_ROWS + 1));
    if (next === first) return;
    list().scrollTop = next * CATALOG_ROW_HEIGHT;
    queueMicrotask(() => list()?.dispatchEvent(new Event("scroll")));
  });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  picker = mount(HistoryPicker, { target: document.body, props: { client } });
  await settled();
  document.querySelector<HTMLElement>(".listbox-picker-trigger")!.click();
  await settled();
  expect(visibleRows()).toEqual(top);
});
afterEach(() => { void unmount(picker); document.body.replaceChildren(); });

test("a late answer for a place that the person left does not leave grey rows at the top", async () => {
  hold = (offset) => offset > 0;
  scrollToRow(180);
  await settled();
  expect(visibleRows()).toEqual(Array(VISIBLE_ROWS).fill("grey"));
  scrollToRow(0);
  await settled();
  for (const go of held.values()) go();
  await settled();
  expect(visibleRows()).toEqual(top);
});

test("a late answer for a place that the person left does not leave grey rows at the end", async () => {
  press("End");
  await settled();
  expect(visibleRows()).toEqual(end);
  hold = (offset) => offset < 100;
  scrollToRow(60);
  await settled();
  scrollToRow(PAST + 1 - VISIBLE_ROWS);
  await settled();
  for (const go of held.values()) go();
  await settled();
  expect(visibleRows()).toEqual(end);
});

test("Home and End bring back an active row that was scrolled away, and a load does not", async () => {
  scrollToRow(180);
  await settled();
  expect(visibleRows()).toEqual(past(179));
  press("Home");
  await settled();
  expect(visibleRows()).toEqual(top);
  press("End");
  await settled();
  scrollToRow(60);
  await settled();
  expect(visibleRows()).toEqual(past(59));
  press("End");
  await settled();
  expect(visibleRows()).toEqual(end);
});
