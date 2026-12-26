import type {
  LayoutItem, LayoutPart, ProposalPart, ProposalStructure, SimplePart, StageDesign
} from "../../../../server/tickets/logic/proposal_parts/contracts.ts";
import { worker_designs } from "../../../../server/tickets/logic/proposal_parts/contracts.ts";

/* The edits of the proposal of a stage. A patch says what changed: fields of a part, a new part,
   a part that went, or the order. So it can go on a newer proposal, and Undo can take back one
   change and leave a later one. A part inside items has the path "items.part". */

export type StageProposal = { readonly structure?: ProposalStructure; readonly design?: StageDesign };
export type Side = "before" | "after" | "left" | "right";
type Fields = Readonly<Record<string, unknown>>;
type Order = { readonly ids: readonly string[]; readonly layout: readonly LayoutItem[] | null };
export type ProposalPatch = {
  /** New values by path and field. `undefined` takes the field away. */
  readonly set: Readonly<Record<string, Fields>>;
  readonly add: readonly ({ readonly path: string; readonly part: ProposalPart } & Anchor)[];
  readonly remove: readonly string[];
  /** The order by list: "" for the card, and the id of the items for the parts inside them. */
  readonly order: Readonly<Record<string, Order>>;
  /** The HTML that draws the card, or null for the standard look. Absent when it did not change. */
  readonly html?: string | null;
};
/** A place beside a part. `row` means above or below its whole row, also when that row has columns. */
type Anchor = { readonly target?: string; readonly side: Side; readonly row?: boolean };

export const parentOf = (path: string): string => path.split(".").slice(0, -1).join(".");
const nameOf = (path: string): string => path.split(".").at(-1)!;
const pathIn = (parent: string, id: string): string => (parent ? `${parent}.${id}` : id);
export function listOf(proposal: StageProposal, parent: string): readonly ProposalPart[] {
  if (!parent) return proposal.structure ?? [];
  const items = proposal.structure?.find((part) => part.id === parent);
  return items?.kind === "items" ? items.parts : [];
}
export const partAt = (proposal: StageProposal, path: string): ProposalPart | undefined =>
  listOf(proposal, parentOf(path)).find((part) => part.id === nameOf(path));
export const htmlOf = ({ design }: StageProposal): string | null => (design && "html" in design ? design.html : null);
const layoutOf = ({ design }: StageProposal): readonly LayoutItem[] | null => (design && "layout" in design ? design.layout : null);

export function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = (value: object) => Object.keys(value).filter((key) => (value as Fields)[key] !== undefined);
  const names = keys(left);
  return names.length === keys(right).length && names.every((key) => same((left as Fields)[key], (right as Fields)[key]));
}

function withList(proposal: StageProposal, parent: string, list: readonly ProposalPart[]): StageProposal {
  if (!parent) return { ...proposal, structure: list };
  return {
    ...proposal,
    structure: proposal.structure!.map((part) => (part.id === parent ? { ...part, parts: list as SimplePart[] } as ProposalPart : part))
  };
}

/* ---------- The layout: what stands beside what ---------- */

const idOf = (item: LayoutPart): string => (typeof item === "string" ? item : item.part);
const columnsOf = (item: LayoutItem): LayoutPart[][] | null =>
  (typeof item === "object" && "columns" in item ? item.columns.map((column) => [column].flat() as LayoutPart[]) : null);
const partsOf = (item: LayoutItem): readonly LayoutPart[] =>
  columnsOf(item)?.flat() ?? (typeof item === "object" && "fold" in item ? item.parts : [item as LayoutPart]);
const idsIn = (layout: readonly LayoutItem[]): string[] => layout.flatMap(partsOf).map(idOf);

/** Every part in its place, also the ones that the layout does not name. They follow the others. */
function fullLayout(proposal: StageProposal): LayoutItem[] {
  const layout = layoutOf(proposal) ?? [];
  const named = new Set(idsIn(layout));
  return [...layout, ...listOf(proposal, "").filter((part) => !named.has(part.id)).map((part) => part.id)];
}

function withoutParts(layout: readonly LayoutItem[], gone: (id: string) => boolean): LayoutItem[] {
  return layout.flatMap((item): LayoutItem[] => {
    const columns = columnsOf(item);
    if (columns) {
      const left = columns.map((column) => column.filter((part) => !gone(idOf(part)))).filter((column) => column.length);
      if (same(left, columns)) return [item];
      return left.length > 1 ? [{ columns: left }] : left.flat();
    }
    if (typeof item === "object" && "fold" in item) {
      const parts = item.parts.filter((part) => !gone(idOf(part)));
      return parts.length ? [{ ...item, parts }] : [];
    }
    return gone(idOf(item as LayoutPart)) ? [] : [item];
  });
}

/** Puts one part beside, above or below another. */
function placeInLayout(layout: readonly LayoutItem[], moved: LayoutPart, target: string, side: Side, row = false): LayoutItem[] {
  const at = layout.findIndex((item) => partsOf(item).some((part) => idOf(part) === target));
  const item = layout[at];
  if (item === undefined) return [...layout, moved];
  const put = (...next: LayoutItem[]) => [...layout.slice(0, at), ...next, ...layout.slice(at + 1)];
  const columns = columnsOf(item);
  const beside = side === "left" || side === "right";
  const into = <Item>(list: readonly Item[], index: number, added: Item): Item[] => [...list.slice(0, index), added, ...list.slice(index)];
  const later = Number(side === "after" || side === "right");
  if (row) return side === "before" ? put(moved, item) : put(item, moved);
  if (columns) {
    const column = columns.findIndex((parts) => parts.some((part) => idOf(part) === target));
    if (beside && columns.length < MOST_COLUMNS) return put({ columns: into(columns, column + later, [moved]) });
    return put({ columns: columns.map((parts, index) => (index === column
      ? into(parts, parts.findIndex((part) => idOf(part) === target) + later, moved) : parts)) });
  }
  if (beside) {
    const there = [...partsOf(item)];
    return put({ columns: side === "left" ? [[moved], there] : [there, [moved]] });
  }
  if (typeof item === "object" && "fold" in item)
    return put({ ...item, parts: into(item.parts, item.parts.findIndex((part) => idOf(part) === target) + later, moved) });
  return side === "before" ? put(moved, item) : put(item, moved);
}
const MOST_COLUMNS = 3;

/** A column of one part has two spellings, and they must not look like a change. */
const tidy = (layout: readonly LayoutItem[]): LayoutItem[] => layout.map((item) => {
  const columns = columnsOf(item);
  return columns ? { columns: columns.map((column) => (column.length === 1 ? column[0]! : column)) } : item;
});

/** The parts stand in the order of the layout, because the Worker writes in that order. A layout
 *  that says nothing more than that order is not saved. */
function arranged(proposal: StageProposal, layout: readonly LayoutItem[]): StageProposal {
  const at = new Map(idsIn(layout).map((id, index) => [id, index]));
  const structure = [...listOf(proposal, "")].sort((one, other) => (at.get(one.id) ?? at.size) - (at.get(other.id) ?? at.size));
  const { design: _design, ...rest } = proposal;
  if (htmlOf(proposal) !== null || worker_designs(proposal)) return { ...proposal, structure };
  return { ...rest, structure, ...(layout.some((item) => typeof item !== "string") ? { design: { layout: tidy(layout) } } : {}) };
}

/* ---------- What a person does ---------- */

export function place(proposal: StageProposal, path: string, target: string, side: Side, row = false): StageProposal {
  const parent = parentOf(path), id = nameOf(path);
  if (id === target || !partAt(proposal, path) || !partAt(proposal, pathIn(parent, target))) return proposal;
  if (parent) {
    const part = partAt(proposal, path)!;
    const rest = listOf(proposal, parent).filter((item) => item !== part);
    const at = rest.findIndex((item) => item.id === target) + Number(side === "after" || side === "right");
    return withList(proposal, parent, [...rest.slice(0, at), part, ...rest.slice(at)]);
  }
  const layout = fullLayout(proposal);
  const moved = layout.flatMap(partsOf).find((part) => idOf(part) === id)!;
  return arranged(proposal, placeInLayout(withoutParts(layout, (other) => other === id), moved, target, side, row));
}

export function insert(proposal: StageProposal, path: string, part: ProposalPart, target?: string, side: Side = "after", row = false): StageProposal {
  const parent = parentOf(path);
  const list = listOf(proposal, parent);
  const there = target !== undefined && list.some((item) => item.id === target);
  const next = withList(proposal, parent, [...list, part]);
  if (there) return place(next, path, target, side, row);
  return !parent && layoutOf(proposal) ? { ...next, design: { layout: fullLayout(next) } } : next;
}

export function drop(proposal: StageProposal, path: string): StageProposal {
  const parent = parentOf(path), id = nameOf(path);
  const list = listOf(proposal, parent).filter((part) => part.id !== id);
  // Items with nothing in them, and a proposal with no parts, cannot be saved.
  if (!list.length) return parent ? proposal : worker_designs(proposal) ? { design: proposal.design } : {};
  const layout = parent ? null : layoutOf(proposal);
  const next = withList(proposal, parent, list);
  return layout ? arranged(next, withoutParts(fullLayout(proposal), (other) => other === id)) : next;
}

export function shift(proposal: StageProposal, path: string, by: -1 | 1): StageProposal {
  const parent = parentOf(path);
  const list = parent ? listOf(proposal, parent).map((part) => part.id) : idsIn(fullLayout(proposal));
  const target = list[list.indexOf(nameOf(path)) + by];
  return target === undefined ? proposal : place(proposal, path, target, by < 0 ? "before" : "after");
}
/** The parts of one list in the order that a person reads them. */
export const readingOrder = (proposal: StageProposal, parent: string): string[] =>
  (parent ? listOf(proposal, parent).map((part) => part.id) : idsIn(fullLayout(proposal)));

export function setFields(proposal: StageProposal, path: string, fields: Fields): StageProposal {
  const parent = parentOf(path), id = nameOf(path);
  return withList(proposal, parent, listOf(proposal, parent).map((part) => {
    if (part.id !== id) return part;
    const next = { ...part, ...fields } as Record<string, unknown>;
    for (const key of Object.keys(fields)) if (fields[key] === undefined) delete next[key];
    return next as unknown as ProposalPart;
  }));
}

/* ---------- Patches ---------- */

/** The place of one part, as a place beside a part that is there already. */
function anchor(proposal: StageProposal, path: string, there: (id: string) => boolean): Anchor {
  const parent = parentOf(path), id = nameOf(path);
  const near = (list: readonly string[]): { target: string; side: Side } | null => {
    const at = list.indexOf(id);
    const above = list.slice(0, at).findLast(there);
    if (above !== undefined) return { target: above, side: "after" };
    const below = list.slice(at + 1).find(there);
    return below === undefined ? null : { target: below, side: "before" };
  };
  if (parent) return near(readingOrder(proposal, parent)) ?? { side: "after" };
  const layout = fullLayout(proposal);
  const rowAt = layout.findIndex((one) => partsOf(one).some((part) => idOf(part) === id));
  const item = layout[rowAt];
  const columns = item === undefined ? undefined : columnsOf(item)?.map((column) => column.map(idOf));
  if (columns) {
    const own = columns.findIndex((column) => column.includes(id));
    const inColumn = near(columns[own]!);
    if (inColumn) return inColumn;
    const left = columns.slice(0, own).flat().findLast(there), right = columns.slice(own + 1).flat().find(there);
    if (left !== undefined) return { target: left, side: "right" };
    if (right !== undefined) return { target: right, side: "left" };
  }
  if (typeof item === "object" && "fold" in item) {
    const inFold = near(item.parts.map(idOf));
    if (inFold) return inFold;
  }
  const above = idsIn(layout.slice(0, rowAt)).findLast(there), below = idsIn(layout.slice(rowAt + 1)).find(there);
  if (above !== undefined) return { target: above, side: "after", row: true };
  return below === undefined ? { side: "after" } : { target: below, side: "before", row: true };
}

function orderOf(proposal: StageProposal, parent: string, keep: (id: string) => boolean): Order {
  const layout = parent ? null : layoutOf(proposal) && withoutParts(fullLayout(proposal), (id) => !keep(id));
  return {
    ids: readingOrder(proposal, parent).filter(keep),
    layout: layout?.some((item) => typeof item !== "string") ? tidy(layout) : null
  };
}

function fieldsBetween(was: ProposalPart, is: ProposalPart): Fields {
  const before = was as unknown as Fields, after = is as unknown as Fields;
  // The parts inside items have patches of their own.
  const inside = was.kind === "items" && is.kind === "items" ? "parts" : "";
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => key !== inside && !same(before[key], after[key]));
  return Object.fromEntries(keys.map((key) => [key, after[key]]));
}

export function diff(was: StageProposal, is: StageProposal): ProposalPatch {
  const set: Record<string, Fields> = {}, order: Record<string, Order> = {};
  const add: ProposalPatch["add"][number][] = [], remove: string[] = [];
  const compare = (parent: string) => {
    const before = new Map(listOf(was, parent).map((part) => [part.id, part]));
    const after = new Map(listOf(is, parent).map((part) => [part.id, part]));
    for (const id of before.keys()) if (!after.has(id)) remove.push(pathIn(parent, id));
    const there = new Set([...before.keys()].filter((id) => after.has(id)));
    if (!same(orderOf(was, parent, (id) => there.has(id)), orderOf(is, parent, (id) => there.has(id))))
      order[parent] = orderOf(is, parent, (id) => there.has(id));
    for (const id of readingOrder(is, parent)) {
      const part = after.get(id)!, old = before.get(id), path = pathIn(parent, id);
      if (!old) {
        add.push({ path, part, ...anchor(is, path, (other) => there.has(other)) });
        there.add(id);
        continue;
      }
      const fields = fieldsBetween(old, part);
      if (Object.keys(fields).length) set[path] = fields;
      if (old.kind === "items" && part.kind === "items") compare(path);
    }
  };
  compare("");
  const html = htmlOf(is);
  return { set, add, remove, order, ...(html === htmlOf(was) ? {} : { html }) };
}

/** The proposal with the patch on it. What the patch names and the proposal does not have stays away. */
export function applyPatch(proposal: StageProposal, patch: ProposalPatch): StageProposal {
  let next = proposal;
  for (const [path, fields] of Object.entries(patch.set)) if (partAt(next, path)) next = setFields(next, path, fields);
  if (patch.html !== undefined) {
    const { design: _design, ...rest } = next;
    next = patch.html === null ? rest : { ...rest, design: { html: patch.html } };
  }
  for (const [parent, { ids, layout }] of Object.entries(patch.order)) next = reorder(next, parent, ids, layout);
  // New parts come first: a proposal never stands empty between the two.
  for (const { path, part, target, side, row } of patch.add)
    if (!partAt(next, path) && (!parentOf(path) || partAt(next, parentOf(path)))) next = insert(next, path, part, target, side, row);
  // An order that names a new part also says how it looks, for example in a fold.
  for (const [parent, { ids, layout }] of Object.entries(patch.order))
    if (patch.add.some(({ path, part }) => parentOf(path) === parent && ids.includes(part.id))) next = reorder(next, parent, ids, layout);
  for (const path of patch.remove) if (partAt(next, path)) next = drop(next, path);
  return same(next, proposal) ? proposal : next;
}

/** The parts that the order names take it, and each other part stays behind the one before it. */
function reorder(proposal: StageProposal, parent: string, ids: readonly string[], layout: Order["layout"]): StageProposal {
  const now = readingOrder(proposal, parent);
  const known = ids.filter((id) => now.includes(id));
  const others = now.filter((id) => !known.includes(id));
  const base: LayoutItem[] = withoutParts(layout ?? known, (id) => !known.includes(id));
  if (parent) {
    let list = known.map((id) => listOf(proposal, parent).find((part) => part.id === id)!);
    for (const id of others) {
      const before = now[now.indexOf(id) - 1];
      const at = before === undefined ? 0 : list.findIndex((part) => part.id === before) + 1;
      list = [...list.slice(0, at), listOf(proposal, parent).find((part) => part.id === id)!, ...list.slice(at)];
    }
    return withList(proposal, parent, list);
  }
  const looks = new Map(fullLayout(proposal).flatMap(partsOf).map((part) => [idOf(part), part]));
  let next = base;
  for (const id of others) {
    const at = anchor(proposal, id, (other) => idsIn(next).includes(other));
    if (at.target === undefined) { next = [...next, looks.get(id)!]; continue; }
    // A place beside a part that now stands in a fold is a row of its own, or the fold would go.
    const inFold = next.some((item) => typeof item === "object" && "fold" in item && partsOf(item).some((part) => idOf(part) === at.target));
    const isRow = at.row || (inFold && (at.side === "left" || at.side === "right"));
    next = placeInLayout(next, looks.get(id)!, at.target, isRow && at.side === "left" ? "before" : at.side, isRow);
  }
  return arranged(proposal, next);
}

/** What the proposal holds at each place that the patch changes, to see whether it changed
 *  somewhere else. `undefined` means that a part which gets new fields is not there. */
export function valuesAt(proposal: StageProposal, patch: ProposalPatch): unknown {
  const comes = (path: string) => patch.add.some((added) => added.path === path);
  if (Object.keys(patch.set).some((path) => !partAt(proposal, path) && !comes(path))) return undefined;
  return {
    set: Object.entries(patch.set).map(([path, fields]) => {
      const part = partAt(proposal, path) as unknown as Fields | undefined;
      return Object.keys(fields).map((key) => part?.[key] ?? null);
    }),
    add: patch.add.map(({ path }) => partAt(proposal, path) ?? null),
    remove: patch.remove.map((path) => partAt(proposal, path) ?? null),
    order: Object.entries(patch.order).map(([parent, { ids }]) => orderOf(proposal, parent, (id) => ids.includes(id))),
    html: patch.html === undefined ? null : htmlOf(proposal)
  };
}

/** Undo of a removal that did not go out: the part is still there, and it takes the words that it had. */
export function withRestored(newer: ProposalPatch, older: ProposalPatch): ProposalPatch {
  const back = newer.add.filter(({ path }) => older.remove.includes(path));
  if (!back.length) return newer;
  const fields = ({ part }: { part: ProposalPart }): Fields => { const { id: _id, kind: _kind, ...rest } = part; return { optional: undefined, ...rest }; };
  return { ...newer, set: { ...newer.set, ...Object.fromEntries(back.map((added) => [added.path, fields(added)])) } };
}

/** What is left of an edit that did not go out yet, when a newer one says something else about the same thing. */
export function withoutNewer(older: ProposalPatch, newer: ProposalPatch): ProposalPatch {
  const gone = (path: string) => newer.remove.some((removed) => path === removed || path.startsWith(`${removed}.`));
  const set = Object.fromEntries(Object.entries(older.set).filter(([path]) => !gone(path)).flatMap(([path, fields]) => {
    const left = Object.entries(fields).filter(([key]) => !(key in (newer.set[path] ?? {})));
    return left.length ? [[path, Object.fromEntries(left)]] : [];
  }));
  const { html, ...rest } = older;
  return {
    ...rest, set,
    add: older.add.filter(({ path }) => !gone(path)),
    remove: older.remove.filter((path) => !newer.add.some((added) => added.path === path)),
    order: Object.fromEntries(Object.entries(older.order).filter(([parent]) => !(parent in newer.order))),
    ...(html === undefined || newer.html !== undefined ? {} : { html })
  };
}

/** A removal of parts that are not saved yet. It also says the order that is left, because other
 *  unsent edits can name a place beside the parts that do not come now. */
export function withOrderLeft(patch: ProposalPatch, shown: StageProposal, unsaved: readonly string[]): ProposalPatch {
  const left = applyPatch(shown, patch);
  const parents = new Set(patch.remove.filter((path) => unsaved.includes(path)).map(parentOf));
  const order = [...parents].filter((parent) => listOf(left, parent).length).map((parent) => [parent, orderOf(left, parent, () => true)] as const);
  return order.length ? { ...patch, order: { ...patch.order, ...Object.fromEntries(order) } } : patch;
}

export const isEmpty = (patch: ProposalPatch): boolean =>
  !patch.add.length && !patch.remove.length && patch.html === undefined
  && !Object.keys(patch.set).length && !Object.keys(patch.order).length;

/** The one part whose words this patch changes and nothing else, or null. "Optional" alone is a choice. */
export function typedPath(patch: ProposalPatch): string | null {
  const [path, ...more] = Object.keys(patch.set);
  if (path === undefined || more.length || patch.add.length || patch.remove.length || patch.html !== undefined || Object.keys(patch.order).length) return null;
  return Object.keys(patch.set[path]!).some((key) => key !== "optional") ? path : null;
}

/** The pieces of a patch whose place did not change from `was` to `now`. */
export function unchangedPieces(patch: ProposalPatch, was: StageProposal, now: StageProposal): ProposalPatch {
  const keeps = (part: Partial<ProposalPatch>): boolean => {
    const one: ProposalPatch = { set: {}, add: [], remove: [], order: {}, ...part };
    const held = valuesAt(now, one);
    return held !== undefined && same(held, valuesAt(was, one));
  };
  const set: Record<string, Fields> = {};
  for (const [path, fields] of Object.entries(patch.set)) {
    const left = Object.entries(fields).filter(([key, value]) => keeps({ set: { [path]: { [key]: value } }, add: patch.add.filter((added) => added.path === path) }));
    if (left.length) set[path] = Object.fromEntries(left);
  }
  return {
    set,
    add: patch.add.filter((added) => keeps({ add: [added] })),
    remove: patch.remove.filter((path) => keeps({ remove: [path] })),
    order: Object.fromEntries(Object.entries(patch.order).filter(([parent, order]) => keeps({ order: { [parent]: order } }))),
    ...(patch.html !== undefined && keeps({ html: patch.html }) ? { html: patch.html } : {})
  };
}

/** Takes back the change from `was` to `is`, and only where the proposal still holds it. */
export function undoPatch(was: StageProposal, is: StageProposal, now: StageProposal): ProposalPatch {
  const first = diff(is, was);
  const back = first.add.some(({ path }) => !parentOf(path)) && layoutOf(was)
    ? { ...first, order: { ...first.order, "": orderOf(was, "", () => true) } } : first;
  return unchangedPieces(back, is, now);
}
