// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { moveToBin, NOTEBOOK_QUERIES } from "../src/lib/notebook/changes.svelte";
import { home } from "../src/lib/notebook/home";
import { queryClient } from "../src/lib/queryClient";
import NotebookDock from "./fixtures/notebook/Dock.svelte";

const entry = { key: "1" };
let dock: Record<string, unknown>;
let props: { place: string; settingsSection: "appearance" | null };
function opened(): typeof props { const kept = $state<typeof props>({ place: "#/docs", settingsSection: null }); return kept; }
const find = <E extends HTMLElement>(query: string) => document.querySelector<E>(query);
const row = (name: string) => [...document.querySelectorAll<HTMLElement>(".notebook-row")].find((one) => one.querySelector("a")?.textContent === name);
const open = () => find("[data-stage-drawer-box]")!.parentElement!.dataset.stageDrawer ?? null;
const visitEntry = (key: string, place: string, settingsSection: "appearance" | null = null) => { entry.key = key; props.place = place; props.settingsSection = settingsSection; flushSync(); };
const press = (place: string) => { find(`[data-stage-place="${place}"]`)!.click(); flushSync(); };

beforeEach(async () => {
  HTMLElement.prototype.showPopover = HTMLElement.prototype.hidePopover = () => {};
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("navigation", { entries: () => [], get currentEntry() { return { ...entry, index: 0, url: location.href }; } });
  entry.key = "1";
  props = opened();
  dock = mount(NotebookDock, { target: document.body, props });
  flushSync();
  await expect.poll(() => row("Pricing notes")).toBeTruthy();
});
afterEach(async () => { await unmount(dock); document.body.innerHTML = ""; });

// Risk: the list goes down on each page, stands over a Manager, or comes up by itself.
it("stays up from page to page, gives its place to More, and goes down at a Manager", () => {
  visitEntry("2", "#/docs/page/00000000-0000-4000-8000-00000000000a");
  expect(open()).toBe("docs");
  expect(find('[data-stage-place="docs"]')!.getAttribute("aria-current")).toBe("page");
  press("settings");
  expect(open()).toBe("settings");
  press("docs");
  expect(open()).toBe("docs");
  visitEntry("3", "#/workspace/manager/m_one");
  expect(open()).toBeNull();
  // A link on the page of a Manager.
  visitEntry("4", "#/docs/page/00000000-0000-4000-8000-00000000000a");
  expect(open()).toBeNull();
  visitEntry("3", "#/workspace/manager/m_one");
  // Back to where it stood open.
  visitEntry("2", "#/docs/page/00000000-0000-4000-8000-00000000000a");
  expect(open()).toBe("docs");
});

// Risk: the words of a refused page have no way out, or they are gone without a question.
it("marks a refused page, and saves it as a page of its own", async () => {
  const refused = () => row("Cafes near the studio");
  expect(refused()!.querySelector("[role=img]")!.getAttribute("aria-label")).toContain("was deleted");
  refused()!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  flushSync();
  const entries = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  expect(entries.map((one) => one.textContent!.trim())).toEqual(["Save as a page of its own", "Throw it away"]);
  entries[0]!.click();
  await expect.poll(() => refused()?.querySelector("[role=img]")).toBeNull();
  expect(refused()).toBeTruthy();
});

// Risk: a new list gets the label of people after a person deleted it. Last here, because the label stays away.
it("offers no list of people without their label, and shows People only while something stands there", async () => {
  const heads = () => [...document.querySelectorAll("h2")].map((one) => one.textContent);
  const add = () => find('[aria-label="New list of people"]');
  const { labels, lists } = await home.read("overview", null);
  const label = labels.find(({ name }) => name === "Person")!;
  expect(add()).toBeTruthy();
  await home.send({ id: "delete the label" }, [{ number: 0, writer: "notebook", about: [{ kind: "label", id: label.id, field: null }], saw: { name: label.name, icon: label.icon }, wants: null }]);
  await queryClient.invalidateQueries({ queryKey: [NOTEBOOK_QUERIES] });
  await expect.poll(add).toBeNull();
  expect([heads(), Boolean(row("Creators"))]).toEqual([["People", "Lists", "Pages"], true]);
  for (const { id, new_pages_get } of lists) if (new_pages_get === label.id) moveToBin({ kind: "list", id });
  await expect.poll(heads).toEqual(["Lists", "Pages"]);
});
