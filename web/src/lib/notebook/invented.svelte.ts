/**
 * Invented pages and lists in the form of the home, until the home has the calls. They live as long
 * as the window. This file goes away with the first real call.
 */
import type { Label, List, NewList, NewPage, NotebookReads, PageInTree, PlaceInTree } from "../../../../server/shared/notebook";
import type { ActAnswer } from "../../../../server/things/contracts";
import type { Thing, UnsentChange, WindowAct, WindowChange } from "../things";
import type { NotebookHome } from "./home";

/** The form of the home gets these two with "Pages and labels". */
export const FIRST_LABELS = { person: "c80ce780-a5f7-4510-adb6-f4fdedf46912", company: "597cac47-ec7e-4bee-b1c8-654561ca199f" } as const;

type Writable<Of> = { -readonly [Name in keyof Of]: Of[Name] };
type Page = Writable<Omit<PageInTree, "order" | "has_pages_inside">> & { in_lists: string[]; in_bin: boolean };
type Change = WindowChange & { act: WindowAct };
const ANSWER_MS = 120;
const refuse = (why: string) => ({ is: "refused", why }) as const;

export function inventedHome(): NotebookHome {
  const at = (name: string) => `00000000-0000-4000-8000-${[...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 0xffffffffffff, 7).toString(16).padStart(12, "0")}`;
  const label = (id: string, name: string, icon: string): Label => ({ id, name, icon, facts: [], columns: [] });
  const list = (name: string, new_pages_get: string | null = null): List => ({ id: at(name), name, new_pages_get, columns: [], in_bin: false });
  let labels = [label(FIRST_LABELS.person, "Person", "person"), label(FIRST_LABELS.company, "Company", "building")];
  let lists = [list("Creators", FIRST_LABELS.person), list("Friends", FIRST_LABELS.person), list("Reel ideas")];
  /** In their order, among those with the same parent. */
  let pages: Page[] = [];
  const add = (name: string, parent: string | null = null, label_id: string | null = null, in_lists: string[] = []) =>
    pages.push({ id: at(name), name, parent_id: parent === null ? null : at(parent), label_id, in_lists: in_lists.map(at), in_bin: false });
  add("January reels"); add("Hook ideas", "January reels"); add("Shot list", "January reels"); add("First reel", "Shot list"); add("Second reel", "Shot list");
  add("How we look"); add("Colors and type", "How we look");
  add("Pricing notes"); add("Trip to Porto"); add("Where to eat", "Trip to Porto");
  add("Joey Tan", null, FIRST_LABELS.person, ["Creators"]); add("Mina Okafor", null, FIRST_LABELS.person, ["Creators", "Friends"]);
  add("Northwind", null, FIRST_LABELS.company); add("Nine sticky notes", null, null, ["Reel ideas"]);

  const made = (name: string, in_lists: NewPage["in_lists"]): NewPage => ({ name, place: { parent_id: null, before: null }, in_lists, values: {} });
  let unsent = $state.raw<readonly UnsentChange[]>([{
    act: { id: at("refused act") },
    change: { number: 0, writer: "notebook", about: [{ kind: "page", id: at("Cafes near the studio"), field: null }], saw: null,
      wants: made("Cafes near the studio", [{ list_id: at("Places to film"), place: { before: null } }]) },
    state: { is: "stopped", answer: refuse("The list “Places to film” was deleted.") },
  }]);

  const page = (id: string) => pages.find((one) => one.id === id && !one.in_bin);
  const inside = (parent: string | null) => pages.filter((one) => one.parent_id === parent && !one.in_bin);
  const order = (one: Page) => String(pages.indexOf(one)).padStart(6, "0");
  /** A page of a deleted label has none. */
  const labelOf = (one: Page) => labels.some(({ id }) => id === one.label_id) ? one.label_id : null;
  const shown = (one: Page): PageInTree => ({ id: one.id, name: one.name, label_id: labelOf(one), parent_id: one.parent_id, order: order(one), has_pages_inside: inside(one.id).length > 0 });
  const pathTo = (id: string): string[] => { const up = page(id)?.parent_id; return up ? [...pathTo(up), up] : []; };
  function put(one: Page, place: PlaceInTree): void {
    pages = pages.filter((other) => other !== one);
    one.parent_id = place.parent_id;
    const before = "before" in place ? pages.findIndex((other) => other.id === place.before) : pages.findIndex((other) => order(other) >= place.order);
    pages.splice(before < 0 ? pages.length : before, 0, one);
  }

  function write({ about, wants }: Change): ReturnType<ActAnswer["get"]> {
    const { kind, id, field } = about[0]! as { kind: string; id: string; field: string | null };
    const saved = { is: "saved", things: [{ kind, id }] } as const;
    if (kind === "label") {
      if (field === null && wants === null) labels = labels.filter((one) => one.id !== id);
      return saved;
    }
    if (kind === "list") {
      if (field === null) lists = [...lists, { id, name: (wants as NewList).name, new_pages_get: (wants as NewList).new_pages_get, columns: [], in_bin: false }];
      else if (field === "bin") lists = lists.filter((one) => one.id !== id);
      return saved;
    }
    if (field === null) {
      const { name, label_id = null, in_lists, place } = wants as NewPage;
      if (place.parent_id !== null && !page(place.parent_id)) return refuse("The page that it stands in was deleted.");
      if (in_lists.some(({ list_id }) => !lists.some((one) => one.id === list_id))) return refuse("Its list was deleted.");
      const one: Page = { id, name, label_id, parent_id: place.parent_id, in_lists: in_lists.map(({ list_id }) => list_id), in_bin: false };
      put(one, place);
      return saved;
    }
    const one = page(id);
    if (!one) return refuse("This page is not here any more.");
    if (field === "name") one.name = wants as string;
    else if (field === "label") one.label_id = wants as string | null;
    else if (field === "bin") one.in_bin = true;
    else if (field === "place") {
      const place = wants as PlaceInTree;
      if (place.parent_id === id || place.parent_id !== null && pathTo(place.parent_id).includes(id)) return refuse("A page cannot stand inside itself.");
      put(one, place);
    } else if (field.startsWith("list:")) one.in_lists = [...one.in_lists, field.slice(5)];
    return saved;
  }

  const reads: { [Read in keyof NotebookReads]?: (question: NotebookReads[Read]["question"]) => NotebookReads[Read]["answer"] } = {
    overview: () => ({ labels: [...labels], lists: [...lists], facts: [] }),
    tree: ({ open, down_to }) => {
      const parents = [null, ...new Set([...open, ...down_to === null ? [] : pathTo(down_to)])];
      return { pages: parents.flatMap(inside).map(shown).filter((one) => one.parent_id !== null || one.has_pages_inside || one.label_id === null && !page(one.id)!.in_lists.length) };
    },
    pages: ({ page_ids }) => ({ fields: [], lists: [], pages: page_ids.map((id) => {
      const one = pages.find((other) => other.id === id);
      return one ? { id, name: one.name, label_id: labelOf(one), order: order(one), made_at: "2027-01-02T10:00:00Z", facts: [], values: {}, in_bin: one.in_bin,
        inside: pathTo(id).map((up) => ({ id: up, name: page(up)!.name })), in_lists: one.in_lists.map((list_id) => ({ list_id, order: "0" })) } : null;
    }) }),
  };

  return {
    read: async (read, question) => {
      await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
      const answer = reads[read];
      if (!answer) throw new Error("The invented home has no such answer.");
      return answer(question);
    },
    send: async (act, changes) => {
      const mine = changes.map((change): UnsentChange => ({ act, change, state: { is: "waits" } }));
      unsent = [...unsent, ...mine];
      await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
      const answers: ActAnswer = new Map(changes.map((change) => [change.number, write({ ...change, act })!]));
      unsent = unsent.flatMap((one) => {
        const answer = mine.includes(one) ? answers.get(one.change.number)! : null;
        if (!answer) return [one];
        return answer.is === "saved" || answer.is === "waits_for_yes" ? [] : [{ ...one, state: { is: "stopped", answer } }];
      });
      return answers;
    },
    unsent: ({ kind, id }) => unsent.filter(({ change }) => change.about[0]?.kind === kind && (id === undefined || change.about[0].id === id)),
    throwAwayUnsent: (thing: Thing) => { unsent = unsent.filter(({ change }) => change.about[0]?.kind !== thing.kind || change.about[0].id !== thing.id); },
  };
}
