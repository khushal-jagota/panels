/** What a person does to pages and lists here. Each act shows at once, and then goes to the home. */
import type { LabelSettings, NewList, NewPage, NotebookChange, PlaceInTree } from "../../../../server/shared/notebook";
import { queryClient } from "../queryClient";
import type { Thing, UnsentChange, WindowChange } from "../things";
import { home } from "./home";
import { FIRST_LABELS } from "./invented.svelte";
import { whyStopped, type ShownPage } from "./tree";

export const NOTEBOOK_QUERIES = "notebook";

/** Acts of this window that the answers on the screen do not hold yet. */
let onTheWay = $state.raw<readonly UnsentChange[]>([]);

/** All changes that an answer of the home can miss, oldest first. */
export function notInTheAnswer(kind: "page" | "list"): readonly UnsentChange[] {
  const waiting = home.unsent({ kind });
  const known = new Set(waiting.map(({ act, change }) => `${act.id} ${change.number}`));
  return [...onTheWay.filter(({ act, change }) => change.about[0]?.kind === kind && !known.has(`${act.id} ${change.number}`)), ...waiting];
}

/** Why the home stopped something, at the row where it happened. The next act clears it. */
export const stoppedAt = $state<{ id: string; why: string }>({ id: "", why: "" });

async function act(changes: readonly Omit<WindowChange, "number">[]): Promise<void> {
  const mine = { id: crypto.randomUUID() };
  const numbered = changes.map((change, number): WindowChange => ({ ...change, number }));
  const shown = numbered.map((change): UnsentChange => ({ act: mine, change, state: { is: "waits" } }));
  onTheWay = [...onTheWay, ...shown];
  stoppedAt.id = "";
  try {
    const answers = await home.send(mine, numbered);
    await queryClient.invalidateQueries({ queryKey: [NOTEBOOK_QUERIES] });
    for (const { number, about, saw, wants } of numbered) {
      const answer = answers.get(number);
      // A new page that was refused stays in the list with its own mark.
      if (!answer || answer.is === "saved" || answer.is === "waits_for_yes" || about[0]!.field === null && saw === null && wants !== null) continue;
      stoppedAt.id = about[0]!.id ?? "";
      stoppedAt.why = whyStopped({ act: mine, change: numbered[number]!, state: { is: "stopped", answer } })!;
    }
  } finally {
    onTheWay = onTheWay.filter((one) => !shown.includes(one));
  }
}
/** Only for a check of the form: a wrong change does not compile. */
const notebook = (change: NotebookChange): Omit<WindowChange, "number"> => change;
const of = <Kind extends Thing["kind"], Name extends string | null>(kind: Kind, id: string, field: Name) =>
  [{ kind, id, part: null, field }] as const;

export function makePage(place: PlaceInTree): string {
  const id = crypto.randomUUID();
  const wants: NewPage = { name: "", place, in_lists: [], values: {} };
  void act([notebook({ writer: "notebook", about: of("page", id, null), saw: null, wants })]);
  return id;
}
export function makeList(newPagesGet: string | null): string {
  const id = crypto.randomUUID();
  const wants: NewList = { name: "", new_pages_get: newPagesGet, fields: [], views: [] };
  void act([notebook({ writer: "notebook", about: of("list", id, null), saw: null, wants })]);
  return id;
}
export function movePage(page: ShownPage, place: PlaceInTree): void {
  void act([notebook({ writer: "notebook", about: of("page", page.id, "place"), saw: { parent_id: page.parent_id, order: page.order! }, wants: place })]);
}
export function putLabelOn(page: ShownPage, labelId: string): void {
  if (page.label_id !== labelId) void act([notebook({ writer: "notebook", about: of("page", page.id, "label"), saw: page.label_id, wants: labelId })]);
}
export function addToList(pageId: string, listId: string): void {
  void act([notebook({ writer: "notebook", about: of("page", pageId, `list:${listId}`), saw: null, wants: { before: null } })]);
}
/** A change of Things and not of the notebook. Its form is not set yet, and this is the one place that knows it. */
export function moveToBin(thing: { kind: "page" | "list"; id: string }): void {
  void act([{ writer: "things", about: of(thing.kind, thing.id, "bin"), saw: false, wants: true }]);
}

/** Takes all that waits for a refused page to a new page at the top, and gives its id. */
export function saveAsPageOfItsOwn(refused: ShownPage, facts: readonly string[], before: string | null): string {
  const id = crypto.randomUUID();
  const changes = home.unsent({ kind: "page", id: refused.id }).map(({ change }): WindowChange => {
    const about = change.about.map((one) => one.kind === "page" && one.id === refused.id ? { ...one, id } : one);
    if (change.about[0]?.field !== null) return { ...change, about };
    const page = change.wants as NewPage;
    // A field of a list has no meaning on a page that does not stand in it.
    const values = Object.fromEntries(Object.entries(page.values).filter(([field]) => facts.includes(field)));
    return { ...change, about, wants: { ...page, place: { parent_id: null, before }, in_lists: [], values } satisfies NewPage };
  });
  void act(changes);
  throwAway({ kind: "page", id: refused.id });
  return id;
}
export function throwAway(thing: Thing): void { home.throwAwayUnsent(thing); }

/** "Creators" stands under People, because its new pages are people. */
export const isForPeople = (newPagesGet: string | null): boolean => newPagesGet === FIRST_LABELS.person;
/** The name of the list with all pages of a label, such as "All reels". */
export function allOf(label: Pick<LabelSettings, "name">): string {
  const name = label.name.trim();
  const one = /^\p{Lu}\p{Ll}/u.test(name) ? name[0]!.toLowerCase() + name.slice(1) : name;
  const many = one === "person" ? "people" : /[^aeiou]y$/.test(one) ? `${one.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(one) ? `${one}es` : `${one}s`;
  return `All ${many}`;
}
