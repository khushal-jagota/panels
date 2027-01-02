/** What a list shows while changes are on their way: the answer of the home with these changes over it. */
import { meaning_of } from "../../../../server/shared/field_types.ts";
import type { Choice, ChoiceSettings, Column, Field, Label, List, ListAnswer, Meaning, NewField, NewPage, NewView, Place, Row, RowSource, Value, View } from "../../../../server/shared/notebook.ts";
import type { Waiting } from "./waiting.svelte";

/** `column:fee` is the field `fee` in the property `column`. */
const parts = (property: string): [name: string, of: string] => {
  const at = property.indexOf(":");
  return at < 0 ? [property, ""] : [property.slice(0, at), property.slice(at + 1)];
};
/** The same list with this one in its place. */
export function put<One extends { readonly order: string }>(all: readonly One[], one: One, place: Place, idOf: (one: One) => string): One[] {
  const others = all.filter((other) => idOf(other) !== idOf(one));
  const at = "before" in place ? others.findIndex((other) => idOf(other) === place.before) : others.findIndex(({ order }) => order >= place.order);
  return at < 0 ? [...others, one] : others.toSpliced(at, 0, one);
}
const replace = <One extends { readonly id: string }>(all: readonly One[], id: string, change: (one: One) => One): One[] => all.map((one) => (one.id === id ? change(one) : one));
const columnId = ({ field_id }: Column) => field_id;
const idOf = ({ id }: { readonly id: string }) => id;

export function read(field: Field, value: Value): Meaning | null {
  return value.is === "links" ? value : meaning_of(field.type, field.choices, value);
}

export function listWith({ list, fields, views }: ListAnswer, of: RowSource, waiting: readonly Waiting[]): ListAnswer {
  let known = list, allFields = fields, allViews = views;
  const show = (field_id: string, place: Place | null): void => {
    if (!known) return;
    const column = known.columns.find((one) => one.field_id === field_id) ?? { field_id, order: "" };
    known = { ...known, columns: place ? put(known.columns, column, place, columnId) : known.columns.filter((one) => one !== column) };
  };
  for (const { change: { about, wants }, stopped } of waiting) {
    const { kind, id, field: property } = about[0]!;
    if (stopped || !id) continue;
    const [name, part] = parts(property ?? "");
    if (kind === of.kind && id === of.id && property) {
      if (name === "column") show(part, wants as Place | null);
      else if (known) known = { ...known, [name]: wants } as List | Label;
    } else if (kind === "field" && property) allFields = replace(allFields, id, (field) => fieldWith(field, name, part, wants));
    else if (kind === "field" && wants && !allFields.some((field) => field.id === id)) {
      const made = wants as NewField;
      allFields = [...allFields, { ...made, id, writer: "notebook", deleted: false, choices: made.choices.map((choice) => ({ ...choice, id: choice.id ?? "", order: "" })) }];
      if (of.kind === "list" && made.list_id === of.id) show(id, { before: null });
    } else if (kind === "view" && property) {
      const moved = name === "place" ? allViews.find((view) => view.id === id) : undefined;
      allViews = moved ? put(allViews, moved, wants as Place, idOf) : replace(allViews, id, (view) => viewWith(view, name, part, wants));
    } else if (kind === "view" && !wants) allViews = allViews.filter((view) => view.id !== id);
    else if (kind === "view" && !allViews.some((view) => view.id === id)) {
      const { place, ...made } = wants as NewView;
      if (made.of.id === of.id) allViews = put(allViews, { ...made, id, order: "" }, place, idOf);
    }
  }
  return { list: known, fields: allFields, views: allViews };
}
function fieldWith(field: Field, name: string, part: string, wants: unknown): Field {
  const choice: Choice | undefined = field.choices.find(({ id }) => id === part);
  if (name === "place_of_choice") return choice ? { ...field, choices: put(field.choices, choice, wants as Place, idOf) } : field;
  if (name !== "choice") return { ...field, [name]: wants };
  if (!wants) return { ...field, choices: field.choices.filter((one) => one !== choice) };
  const made = { order: "", ...choice, ...(wants as ChoiceSettings), id: part };
  return { ...field, choices: choice ? replace(field.choices, part, () => made) : [...field.choices, made] };
}
function viewWith(view: View, name: string, part: string, wants: unknown): View {
  if (name !== "width") return { ...view, [name]: wants };
  const { [part]: _, ...widths } = view.widths;
  return { ...view, widths: wants === null ? widths : { ...widths, [part]: wants as number } };
}

export interface ShownRow extends Row {
  /** Why the home did not take this new page. It stays here with what somebody typed. */
  readonly stopped?: Waiting["stopped"];
}
export interface ShownRows {
  readonly rows: readonly ShownRow[];
  /** Came into the list, and no answer has them yet. They stand at the end. */
  readonly added: readonly ShownRow[];
  readonly gone: ReadonlySet<string>;
}
export function rowsWith(rows: readonly Row[], of: RowSource, fields: readonly Field[], waiting: readonly Waiting[], newPagesGet: string | null, nameOf: (page: string) => string): ShownRows {
  const shown = new Map<string, ShownRow>(rows.map((row) => [row.page_id, row]));
  const byId = new Map(fields.map((field) => [field.id, field]));
  const added = new Set<string>(), gone = new Set<string>();
  let order: readonly { readonly id: string; readonly order: string }[] = rows.map(({ page_id, order }) => ({ id: page_id, order: order ?? "" }));
  const withValue = (row: ShownRow, field_id: string, value: Value | null): ShownRow => {
    const { [field_id]: _, ...values } = row.values;
    const field = byId.get(field_id), means = value && field && read(field, value);
    return { ...row, values: means ? { ...values, [field_id]: { means, value } } : values };
  };
  const place = (id: string, to: Place): void => { order = put(order, order.find((one) => one.id === id) ?? { id, order: "" }, to, idOf); };
  for (const { change: { about, wants }, stopped } of waiting) {
    const { kind, id, field: property } = about[0]!;
    if (!id) continue;
    if (kind === "field" && property === "type" && !stopped) {
      for (const [page, row] of shown) { const value = row.values[id]?.value; if (value) shown.set(page, withValue(row, id, value)); }
      continue;
    }
    if (kind !== "page") continue;
    const row = shown.get(id);
    if (property === null) {
      if (!wants || row) continue;
      const { name, in_lists, values, label_id = in_lists[0]?.list_id === of.id ? newPagesGet : null } = wants as NewPage;
      const at = of.kind === "list" ? in_lists.find(({ list_id }) => list_id === of.id)?.place : label_id === of.id ? { before: null } : undefined;
      if (!at) continue;
      let made: ShownRow = { page_id: id, name, label_id, order: "", values: {}, stopped };
      for (const [field_id, value] of Object.entries(values)) made = withValue(made, field_id, value);
      shown.set(id, made);
      added.add(id);
      place(id, at);
      continue;
    }
    if (stopped) continue;
    const [name, part] = parts(property);
    if (name === "list" && part === of.id && of.kind === "list") {
      if (!wants) { gone.add(id); continue; }
      gone.delete(id);
      if (!row) { shown.set(id, { page_id: id, name: nameOf(id), label_id: null, order: "", values: {} }); added.add(id); }
      place(id, wants as Place);
    } else if (!row) continue;
    else if (name === "name") shown.set(id, { ...row, name: wants as string });
    else if (name === "value") shown.set(id, withValue(row, part, wants as Value | null));
  }
  const all = order.flatMap(({ id }) => (gone.has(id) ? [] : [shown.get(id)!]));
  // A new page also stands at its place only if all rows before that place are here. At the end is always true.
  return { rows: all.filter(({ page_id }) => !added.has(page_id)), added: all.filter(({ page_id }) => added.has(page_id)), gone };
}
