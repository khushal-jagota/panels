import { expect, it } from "vitest";
import { treeOf } from "../src/lib/notebook/tree";
import type { PageInTree } from "../../server/shared/notebook";
import type { UnsentChange } from "../src/lib/things";

const page = (id: string, order: string, more: Partial<PageInTree> = {}): PageInTree => ({ id, name: id, label_id: null, parent_id: null, order, has_pages_inside: false, ...more });
const change = (id: string, field: string | null, wants: unknown, state: UnsentChange["state"] = { is: "waits" }): UnsentChange =>
  ({ act: { id: `${id}-${field}` }, change: { number: 0, writer: "notebook", about: [{ kind: "page", id, field }], saw: null, wants }, state });
const refused = { is: "stopped", answer: { is: "refused", why: "Its list was deleted." } } as const;
const answer = { pages: [page("b", "2"), page("a", "1", { has_pages_inside: true }), page("a1", "1", { parent_id: "a" })] };
const ids = (tree: ReturnType<typeof treeOf>, parent: string | null) => tree.inside(parent).map(({ id }) => id);

// Risk: a press does not show until the home answers, or shows twice when it does.
it("shows a new, a moved and a deleted page at once, and only once after the answer", () => {
  const made = change("n", null, { name: "", in_lists: [], values: {}, place: { parent_id: null, before: "a" } });
  const moved = change("a1", "place", { parent_id: "b", before: null });
  const tree = treeOf(answer, [made, moved]);
  expect(ids(tree, null)).toEqual(["n", "a", "b"]);
  expect([ids(tree, "b"), tree.page("a")!.has_pages_inside, tree.isIn("a1", "b")]).toEqual([["a1"], false, true]);
  expect(ids(treeOf({ pages: [...answer.pages, page("n", "0")] }, [made]), null)).toEqual(["n", "a", "b"]);
  expect(ids(treeOf(answer, [change("b", "bin", true)]), null)).toEqual(["a"]);
});

// Risk: a page that the home refused leaves the list with the words in it, or a refused move shows as done.
it("keeps a refused new page with its reason, and leaves a page whose move was refused in its place", () => {
  const made = change("n", null, { name: "", in_lists: [{ list_id: "gone", place: { before: null } }], values: {}, place: { parent_id: "gone", before: null } }, refused);
  const tree = treeOf(answer, [made, change("n", "name", "Cafes"), change("b", "place", { parent_id: "a", before: null }, refused)]);
  expect(ids(tree, null)).toEqual(["a", "b", "n"]);
  expect(tree.page("n")).toMatchObject({ name: "Cafes", refused: "Its list was deleted." });
});

// Risk: a page stands in its list and under Pages too.
it("leaves out a page at the top that a list or a label shows, unless it holds pages", () => {
  const changes = [change("b", "label", "person"), change("a", "label", "person")];
  expect(ids(treeOf(answer, changes), null)).toEqual(["a"]);
  expect(ids(treeOf(answer, [change("b", "list:x", { before: null })]), null)).toEqual(["a"]);
});

// Risk: the whole list breaks while a page under a folded one moves.
it("waits for the answer with a moved page that it does not know yet", () => {
  expect(ids(treeOf(answer, [change("folded", "place", { parent_id: null, before: null })]), null)).toEqual(["a", "b"]);
});
