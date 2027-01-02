// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount, type Component } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Field, ListAnswer, Row, RowsAnswer } from "../../server/shared/notebook.ts";
import type { ActAnswer } from "../../server/things/contracts.ts";
import type { ListsHost, WindowChange } from "../src/lib/lists/contracts";
import { queryClient } from "../src/lib/queryClient";
import ListViewInApp from "./fixtures/lists/ListViewInApp.svelte";

const FEE: Field = { id: "fee", name: "Fee", type: { is: "money", currency: "EUR" }, list_id: "creators", choices: [], writer: "notebook", deleted: false };
const row = (page_id: string, name: string, fee?: number): Row =>
  ({ page_id, name, label_id: null, order: page_id, values: fee === undefined ? {} : { fee: { means: { is: "number", number: fee }, value: { is: "written", words: String(fee) } } } });

/** What the home holds now. */
let rows: Row[];
let holdsUntil: string | null;
let revision: number;
let list: ListAnswer;
let sent: (readonly WindowChange[])[];
let answer: () => void;
const listAnswer = (): ListAnswer => ({
  list: { id: "creators", name: "Creators", new_pages_get: null, columns: [{ field_id: "fee", order: "a" }], in_bin: false },
  fields: [FEE],
  views: [{ id: "view", of: { kind: "list", id: "creators" }, name: "Table", shows: "table", by: null, sort: null, filters: [], widths: {}, order: "a" }]
});
const rowsAnswer = (): RowsAnswer => ({ rows: { is: "table", rows }, total: rows.length, left_out: 0, sums: {}, holds_until: holdsUntil });
function read(key: string): unknown {
  return key.startsWith("/api/notebook/list") ? list : key.startsWith("/api/notebook/rows") ? rowsAnswer() : key.startsWith("/api/notebook/pages") ? { pages: [], fields: [], lists: [] } : { labels: [], lists: [], facts: [] };
}
function answerTo(path: string): unknown {
  const url = new URL(path, "http://home");
  const key = url.searchParams.get("key");
  if (key) return { key, epoch: "one", revision: String(revision), body: read(key) };
  const keys = url.searchParams.get("keys");
  if (keys) return { epoch: "one", resources: (JSON.parse(keys) as string[]).map((one) => ({ key: one, revision: String(revision) })) };
  return url.pathname === "/api/last-views" ? { view_id: null } : { first_day: "monday", hours: 24, time_zone: "Europe/Lisbon", device_time_zone: null };
}
const snippet = (html: string) => createRawSnippet(() => ({ render: () => html })) as unknown as ListsHost["ThingLink"];
const host: ListsHost = {
  send: (_act, changes) => new Promise((done) => {
    sent.push(changes);
    answer = () => done(new Map(changes.map(({ number }) => [number, { is: "saved", things: [] }])) as ActAnswer);
  }),
  unsent: () => [],
  nameOf: ({ id }) => id,
  hrefOf: ({ id }) => `#/docs/page/${id}`,
  ThingLink: snippet("<a>link</a>"),
  PageIcon: snippet("<i></i>") as unknown as ListsHost["PageIcon"],
  kinds: [],
  open() {},
  find: async () => [],
  moveToBin: async () => undefined
};

let app: object;
const settle = async (ms = 20) => { await new Promise((done) => setTimeout(done, ms)); flushSync(); };
const names = () => [...document.querySelectorAll("tbody .name a")].map((link) => link.textContent);
const shownRow = (name: string) => [...document.querySelectorAll("tbody tr")].find((one) => one.textContent!.includes(name))!;
beforeEach(async () => {
  Object.assign(HTMLElement.prototype, { showPopover() {}, hidePopover() {}, animate: () => ({ finished: Promise.resolve(), cancel() {} }) });
  vi.stubGlobal("fetch", async (path: string) => new Response(JSON.stringify(answerTo(path)), { headers: { "content-type": "application/json" } }));
  rows = [row("joey", "Joey Tan", 400), row("mina", "Mina Okafor", 350)];
  holdsUntil = null;
  revision = 1;
  list = listAnswer();
  sent = [];
  app = mount(ListViewInApp as Component<{ host: ListsHost }>, { target: document.body, props: { host } });
  await settle(60);
});
afterEach(async () => { await unmount(app); queryClient.clear(); vi.unstubAllGlobals(); });

function typeInto(input: HTMLInputElement, words: string): void {
  input.value = words;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  flushSync();
}

// Risk: a person waits for the home before a new row takes words, or sees the row twice or not at all once the home has it.
it("shows a new row and its first value at once, and one time", async () => {
  document.querySelector<HTMLElement>(".new button")!.click();
  flushSync();
  typeInto(document.querySelector<HTMLInputElement>(".new input")!, "Noor Haddad");
  const answerRow = answer;
  expect(names()).toEqual(["Joey Tan", "Mina Okafor", "Noor Haddad"]);
  const { id } = sent[0]![0]!.about[0]!;
  shownRow("Noor").querySelector<HTMLElement>(".field-value > button")!.click();
  flushSync();
  typeInto(shownRow("Noor").querySelector<HTMLInputElement>(".field-value input")!, "500");
  expect(sent[1]![0]).toMatchObject({ about: [{ kind: "page", id, field: "value:fee" }], saw: null, wants: { is: "written", words: "500" } });
  rows = [...rows, row(id!, "Noor Haddad")];
  revision += 1;
  answerRow();
  await settle(60);
  expect(names()).toEqual(["Joey Tan", "Mina Okafor", "Noor Haddad"]);
  expect(shownRow("Noor").textContent).toContain("€500");
});

// Risk: a row jumps away under the pointer when a value moves on by itself, or the list never asks for the new value.
it("asks again when a value moves on, and moves no row under the pointer", async () => {
  const body = document.querySelector("tbody")!;
  holdsUntil = new Date(Date.now() + 80).toISOString();
  revision += 1;
  document.querySelector<HTMLElement>("thead .name button")!.click();
  answer();
  await settle(40);
  body.dispatchEvent(new Event("pointerenter"));
  flushSync();
  rows = [row("mina", "Mina Okafor", 900), row("joey", "Joey Tan", 400)];
  holdsUntil = null;
  await settle(150);
  expect(names()).toEqual(["Joey Tan", "Mina Okafor"]);
  expect(shownRow("Mina").textContent).toContain("€900");
  body.dispatchEvent(new Event("pointerleave"));
  flushSync();
  expect(names()).toEqual(["Mina Okafor", "Joey Tan"]);
});

// Risk: "Move to the Bin" takes along a chosen row that a filter hides.
it("chooses nothing after the filter changed", async () => {
  document.querySelector<HTMLElement>("[role=checkbox].tick")!.click();
  flushSync();
  expect(document.querySelector(".count")!.textContent).toBe("1 selected");
  const view = list.views[0]!;
  list = { ...list, views: [{ ...view, filters: [{ field_id: "fee", test: { is: "numbers", from: 100, to: null }, or_empty: false }] }] };
  revision += 1;
  await queryClient.invalidateQueries();
  await settle();
  expect(document.querySelector(".count")).toBeNull();
});
