import type { NewPage, PageInTree, PlaceInTree, TreeAnswer } from "../../../../server/shared/notebook";
import type { UnsentChange } from "../things";

/** A page as it stands on the screen, with the changes that the home does not have yet. */
export interface ShownPage extends Omit<PageInTree, "order"> {
  /** What the home has. Null for a page that it does not have. */
  readonly order: string | null;
  /** Why the home did not take this new page. */
  readonly refused: string | null;
}
export interface Tree {
  page(id: string): ShownPage | undefined;
  /** In their order. Null is the top. */
  inside(parent: string | null): readonly ShownPage[];
  /** Is this page inside that one, at any depth? */
  isIn(id: string, parent: string): boolean;
}

/** What stopped a change, in words for the person. */
export function whyStopped(change: UnsentChange): string | null {
  if (change.state.is !== "stopped") return null;
  const { answer } = change.state;
  if (answer.is === "changed_since") return "Somebody changed it at the same time.";
  return answer.is === "choose" ? answer.question : answer.why;
}

const makes = ({ change: { about, saw, wants } }: UnsentChange): boolean => about[0]?.field === null && saw === null && wants !== null;

export function treeOf(answer: TreeAnswer, unsent: readonly UnsentChange[]): Tree {
  const pages = new Map<string, ShownPage>();
  const rows = new Map<string | null, string[]>();
  const inAList = new Set<string>();
  const row = (parent: string | null): string[] => {
    let ids = rows.get(parent);
    if (!ids) rows.set(parent, ids = []);
    return ids;
  };
  const change = (id: string, to: Partial<ShownPage>): void => { const page = pages.get(id); if (page) pages.set(id, { ...page, ...to }); };
  const isIn = (id: string, parent: string): boolean => {
    for (let up = pages.get(id)?.parent_id ?? null; up !== null; up = pages.get(up)?.parent_id ?? null) if (up === parent) return true;
    return false;
  };
  const takeOut = (id: string): void => {
    const page = pages.get(id);
    if (!page) return;
    const ids = row(page.parent_id);
    if (ids.includes(id)) ids.splice(ids.indexOf(id), 1);
    if (page.parent_id !== null && !ids.length) change(page.parent_id, { has_pages_inside: false });
  };
  const put = (id: string, place: PlaceInTree): void => {
    // The answer holds only the pages that show.
    if (!pages.has(id)) return;
    takeOut(id);
    // The page that it stands in can be gone.
    const parent = place.parent_id !== null && pages.has(place.parent_id) ? place.parent_id : null;
    const ids = row(parent);
    const at = "before" in place && place.before !== null ? ids.indexOf(place.before) : -1;
    ids.splice(at < 0 ? ids.length : at, 0, id);
    change(id, { parent_id: parent });
    if (parent !== null) change(parent, { has_pages_inside: true });
  };

  for (const page of [...answer.pages].sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0)) {
    pages.set(page.id, { ...page, refused: null });
    row(page.parent_id).push(page.id);
  }
  for (const one of unsent) {
    const about = one.change.about[0];
    if (about?.kind !== "page" || about.id === null) continue;
    const { id, field } = about, { wants } = one.change;
    if (makes(one)) {
      const { name, label_id = null, in_lists, place } = wants as NewPage;
      // The home can answer before the change leaves this list.
      if (pages.has(id)) continue;
      pages.set(id, { id, name, label_id, parent_id: null, order: null, has_pages_inside: false, refused: whyStopped(one) });
      put(id, place);
      if (in_lists.length) inAList.add(id);
      continue;
    }
    // A refused page shows all that waits for it. For any other page, a stopped change did not happen.
    if (one.state.is === "stopped" && !pages.get(id)?.refused) continue;
    if (field === "name") change(id, { name: wants as string });
    else if (field === "label") change(id, { label_id: wants as string | null });
    else if (field === "place") put(id, wants as PlaceInTree);
    else if (field === "bin") takeOut(id);
    else if (field?.startsWith("list:") && wants !== null) inAList.add(id);
  }

  return {
    page: (id) => pages.get(id),
    isIn,
    inside: (parent) => (rows.get(parent) ?? []).map((id) => pages.get(id)!).filter((page) =>
      // Its list, or the one of its label, shows it. The home leaves it out too.
      parent !== null || page.has_pages_inside || page.refused !== null || page.label_id === null && !inAList.has(page.id)),
  };
}
