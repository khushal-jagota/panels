// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount, type Component } from "svelte";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Field, FieldType, ReadValue, Value } from "../../server/shared/notebook.ts";
import type { ChangeAnswer } from "../../server/things/contracts.ts";
import FieldValue from "../src/lib/lists/FieldValue.svelte";
import type { ListsHost, WindowChange } from "../src/lib/lists/contracts";

const field = (type: FieldType, more: Partial<Field> = {}): Field => ({ id: "fee", name: "Fee", type, list_id: "list", choices: [], writer: "notebook", deleted: false, ...more });
const euros = (words: string, number: number): ReadValue => ({ means: { is: "number", number }, value: { is: "written", words } });
const written = (words: string): Value => ({ is: "written", words });
const MONEY: FieldType = { is: "money", currency: "EUR" };

let calls: { act: string; changes: readonly WindowChange[] }[];
/** Each call waits for one of these. */
let answers: ((answer: ChangeAnswer) => void)[];
const props = $state<{ pageId: string; field: Field; value: ReadValue | undefined; host: ListsHost; place: "table" }>({
  pageId: "page", field: field(MONEY), value: undefined, place: "table",
  host: {
    send: ({ id }, changes) => new Promise((done) => {
      calls.push({ act: id, changes });
      answers.push((answer) => done(new Map(changes.map(({ number }) => [number, number === changes.at(-1)!.number ? answer : { is: "saved", things: [] }]))));
    }),
    nameOf: ({ id }) => ({ harbor: "Harbor Films", north: "Northwind", list: "Companies" })[id] ?? id,
    ThingLink: createRawSnippet(() => ({ render: () => "<a>link</a>" })) as unknown as ListsHost["ThingLink"],
    open() {},
    find: async () => []
  }
});
let app: object;
beforeEach(() => {
  // happy-dom has no popover, and its animations reject when they are cancelled.
  Object.assign(HTMLElement.prototype, { showPopover() {}, hidePopover() {}, animate: () => ({ finished: Promise.resolve(), cancel() {} }) });
  calls = [];
  answers = [];
});
afterEach(() => unmount(app));

function show(one: Field, value: ReadValue | undefined): void {
  Object.assign(props, { field: one, value });
  app = mount(FieldValue as Component<typeof props>, { target: document.body, props });
  flushSync();
}
const settle = async () => { for (let turn = 0; turn < 3; turn += 1) { await new Promise((done) => setTimeout(done)); flushSync(); } };
const shown = () => document.querySelector(".field-value")!.textContent!.trim();
const press = (name: string) => { [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((row) => row.textContent!.includes(name))!.click(); flushSync(); };
const openIt = () => { document.querySelector<HTMLElement>(".field-value > button")!.click(); flushSync(); };
function type(words: string, key = "Enter"): void {
  const input = document.querySelector("input")!;
  input.value = words;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  flushSync();
}
const SAVED: ChangeAnswer = { is: "saved", things: [] };

// Risk: a value flickers back to an old one while changes are on their way, or hides what somebody else wrote later.
it("shows a typed value at once, until the home gives a newer one", async () => {
  show(field(MONEY), euros("350", 350));
  openIt();
  type("400");
  expect(shown()).toBe("€400");
  openIt();
  type("1,200.50");
  expect(calls.map(({ changes }) => [changes[0]!.saw, changes[0]!.wants])).toEqual([[written("350"), written("400")], [written("400"), written("1,200.50")]]);

  answers[0]!(SAVED);
  props.value = euros("400", 400);
  await settle();
  expect(shown()).toBe("€1,200.50");
  answers[1]!(SAVED);
  await settle();
  expect(shown()).toBe("€1,200.50");
  props.value = euros("1,200.50", 1200.5);
  await settle();
  // An undo brings back the value that stood there before the edits.
  props.value = euros("400", 400);
  await settle();
  expect(shown()).toBe("€400");

  openIt();
  type("90");
  expect(calls[2]!.changes[0]).toMatchObject({ saw: written("400"), wants: written("90") });
  // The home shows the edit and its undo before the answer comes.
  props.value = euros("90", 90);
  await settle();
  props.value = euros("400", 400);
  await settle();
  answers[2]!(SAVED);
  await settle();
  expect(shown()).toBe("€400");

  openIt();
  type("7", "Escape");
  expect([shown(), calls.length]).toEqual(["€400", 3]);
});

// Risk: a stopped change is lost without a word, or the answer of a person starts a second act.
it("asks at the value when the writer stops a change, and keeps the typed words", async () => {
  show(field(MONEY), euros("350", 350));
  openIt();
  type("400");
  answers[0]!({ is: "choose", question: "For which month?", choices: [{ line: "January", about: calls[0]!.changes[0]!.about, words: { month: "1" } }] });
  await settle();
  expect(document.querySelector("[role=menu]")!.textContent).toContain("For which month?");
  press("January");
  expect(calls[1]).toEqual({ act: calls[0]!.act, changes: [{ ...calls[0]!.changes[0], words: { month: "1" } }] });

  answers[1]!({ is: "changed_since", now: written("500") });
  await settle();
  press("Change it to €400");
  expect(calls[2]!.act).not.toBe(calls[0]!.act);
  expect(calls[2]!.changes[0]).toMatchObject({ saw: written("500"), wants: written("400") });

  answers[2]!({ is: "refused", why: "This list is in the Bin." });
  await settle();
  press("Edit");
  expect(document.querySelector("input")!.value).toBe("400");
});

// Risk: the value names a choice or a page that the home does not have.
it("makes a new choice and a new page in the same act as the value that takes them", async () => {
  show(field({ is: "choice" }), undefined);
  openIt();
  type("Filming");
  expect(shown()).toBe("Filming");
  const [made, took] = calls[0]!.changes;
  expect([made!.about[0]!.field, took!.wants]).toEqual([`choice:${(took!.wants as { choice_id: string }).choice_id}`, { is: "choice", choice_id: expect.any(String) }]);
  unmount(app);

  const harbor = { kind: "page", id: "harbor", part: null };
  show(field({ is: "link", only: { is: "list", list_id: "list" }, brings_messages: null }, { writer: "people" }), { means: { is: "links", to: [harbor] }, value: { is: "links", to: [harbor] } });
  openIt();
  await settle();
  const input = document.querySelector("input")!;
  input.value = "Lumen";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  press("New in Companies: “Lumen”");
  // Another writer finds the new page only after it is saved.
  expect(calls[1]!.changes).toHaveLength(1);
  answers[1]!(SAVED);
  await settle();
  const page = calls[1]!.changes[0]!;
  expect(page.wants).toMatchObject({ name: "Lumen", in_lists: [{ list_id: "list", place: { before: null } }] });
  expect(calls[2]).toMatchObject({ act: calls[1]!.act, changes: [{ number: 1, writer: "people", wants: { is: "links", to: [harbor, { kind: "page", id: page.about[0]!.id, part: null }] } }] });
});
