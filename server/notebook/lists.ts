/** Lists as a screen gets them: which fields they can show, which ones show, and their views. */
import type { ReadSql } from '../core/database/contracts.ts';
import type {
  Column,
  Label,
  List,
  ListAnswer,
  ListQuestion,
  RowSource,
} from '../shared/notebook.ts';
import { fields_of_lists, shown_field, type KnownField } from './data/fields.ts';
import { all_labels, label_with_id } from './data/labels.ts';
import { all_lists, columns_of, list_with_id, views_of, type SavedList } from './data/lists.ts';
import { label_for_new_pages } from './changes/pages.ts';
import type { NotebookParts } from './contracts.ts';
import { facts_with_given } from './handed_in.ts';

/** All that this list can show. Null: all pages, which have only facts. */
export const fields_for = (
  sql: ReadSql,
  of: RowSource | null,
  parts: NotebookParts,
): KnownField[] => [
  ...(of?.kind === 'list' ? fields_of_lists(sql, [of.id]) : []),
  ...facts_with_given(sql, parts),
];
/**
 * The columns that show, by the id of their list or label. One of a deleted field keeps its place
 * for the day when the field comes back.
 */
export function columns_shown(
  sql: ReadSql,
  sources: readonly RowSource[],
  fields: readonly KnownField[],
): (id: string) => readonly Column[] {
  const columns = columns_of(
    sql,
    sources.map(({ id }) => id),
  );
  const shown = new Map(fields.filter(({ deleted }) => !deleted).map((field) => [field.id, field]));
  return (id) =>
    (columns.get(id) ?? [])
      .filter(({ field_id }) => {
        const field = shown.get(field_id);
        return field !== undefined && (field.list_id === null || field.list_id === id);
      })
      .map(({ field_id, order }) => ({ field_id, order }));
}
const as_list = (sql: ReadSql, list: SavedList, columns: readonly Column[]): List => ({
  ...list,
  new_pages_get: label_for_new_pages(sql, list),
  columns,
  in_bin: false,
});
export function read_lists(
  sql: ReadSql,
  which: (id: string) => boolean,
  facts: readonly KnownField[],
) {
  const lists = all_lists(sql).filter(({ id }) => which(id));
  const ids = lists.map(({ id }) => id);
  const fields = fields_of_lists(sql, ids);
  const columns = columns_shown(
    sql,
    ids.map((id) => ({ kind: 'list', id })),
    [...fields, ...facts],
  );
  return { lists: lists.map((list) => as_list(sql, list, columns(list.id))), fields };
}
export function read_labels(sql: ReadSql, facts: readonly KnownField[]): Label[] {
  const labels = all_labels(sql);
  const columns = columns_shown(
    sql,
    labels.map(({ id }) => ({ kind: 'label', id })),
    facts,
  );
  return labels.map((label) => ({ ...label, columns: columns(label.id) }));
}
export function read_list(sql: ReadSql, { of }: ListQuestion, parts: NotebookParts): ListAnswer {
  const fields = fields_for(sql, of, parts);
  const columns = columns_shown(sql, [of], fields)(of.id);
  const list = of.kind === 'list' ? list_with_id(sql, of.id) : null;
  const label = of.kind === 'label' ? label_with_id(sql, of.id) : null;
  const found = list ? as_list(sql, list, columns) : label && { ...label, columns };
  if (!found) return { list: null, fields: [], views: [] };
  return {
    list: found,
    // The other side of a link comes back only with the field that links.
    fields: fields
      .filter(({ deleted, type }) => !deleted || type.is !== 'link_back')
      .map(shown_field),
    views: views_of(sql, of.id),
  };
}
