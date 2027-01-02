import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { ChoiceSettings, Field, FieldSettings, FieldType } from '../../shared/notebook.ts';
import type { KnownChoice } from '../../shared/field_types.ts';
import { order_between } from '../logic/order.ts';

/** As `Field`, and each choice also has the words from which it was made. */
export interface KnownField extends Omit<Field, 'choices'> {
  readonly choices: readonly KnownChoice[];
}
interface FieldRow {
  field_id: string;
  name: string;
  type: string;
  list_id: string | null;
  deleted: 0 | 1;
  /** Only of the other side of a link: the name of that field or its list, and if that one shows. */
  side_name: string | null;
  side_shows: 0 | 1 | null;
}
interface ChoiceRow {
  choice_id: string;
  field_id: string;
  name: string;
  colour: string;
  ends_here: 0 | 1;
  place: string;
  made_from: string | null;
}
function with_choices(sql: ReadSql, rows: readonly FieldRow[]): KnownField[] {
  const choices = Map.groupBy(
    sql.all<ChoiceRow>(
      `SELECT choice_id,field_id,name,colour,ends_here,place,made_from FROM notebook_choices
       WHERE deleted=0 AND field_id IN (SELECT value FROM json_each(?)) ORDER BY place,choice_id`,
      [JSON.stringify(rows.map(({ field_id }) => field_id))],
    ),
    ({ field_id }) => field_id,
  );
  return rows.map(({ field_id, name, type, list_id, deleted, side_name, side_shows }) => ({
    id: field_id,
    name: name || (side_name ?? ''),
    type: JSON.parse(type) as FieldType,
    list_id,
    choices: (choices.get(field_id) ?? []).map((one) => ({
      id: one.choice_id,
      name: one.name,
      colour: one.colour,
      ends_here: one.ends_here === 1,
      order: one.place,
      made_from: one.made_from,
    })),
    writer: type.startsWith('{"is":"linked_date"') ? null : 'notebook',
    deleted: deleted === 1 || side_shows === 0,
  }));
}
/** The other side of a link goes away and comes back with the list of its field. */
const FIELDS = `SELECT f.field_id,f.name,f.type,f.list_id,f.deleted,
    CASE WHEN o.field_id IS NULL THEN NULL WHEN o.list_id IS NULL THEN o.name
      WHEN l.name='' THEN 'Untitled list' ELSE l.name END AS side_name,
    CASE WHEN o.field_id IS NULL THEN NULL
      ELSE o.list_id IS NULL OR l.deleted=0 END AS side_shows
  FROM notebook_fields f
  LEFT JOIN notebook_fields o
    ON f.type LIKE '{"is":"link_back"%' AND o.field_id=json_extract(f.type,'$.field_id')
  LEFT JOIN notebook_lists l ON l.list_id=o.list_id`;
/** The fields of all pages, the oldest first. */
export const all_facts = (sql: ReadSql): KnownField[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(`${FIELDS} WHERE f.list_id IS NULL AND f.deleted=0 ORDER BY f.number`),
  );
/** The fields of these lists, also the deleted ones, the oldest first. */
export const fields_of_lists = (sql: ReadSql, list_ids: readonly string[]): KnownField[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(
      `${FIELDS} WHERE f.list_id IN (SELECT value FROM json_each(?)) ORDER BY f.number`,
      [JSON.stringify(list_ids)],
    ),
  );
export const fields_with_ids = (sql: ReadSql, ids: readonly string[]): KnownField[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(
      `${FIELDS} WHERE f.field_id IN (SELECT value FROM json_each(?)) ORDER BY f.number`,
      [JSON.stringify(ids)],
    ),
  );
/** Those that link, also if they are narrowed, and whose mark `brings_messages` is not false. */
export const link_fields = (
  sql: ReadSql,
): (KnownField & { readonly type: Extract<FieldType, { is: 'link' }> })[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(
      `${FIELDS} LEFT JOIN notebook_lists own ON own.list_id=f.list_id
       WHERE f.deleted=0 AND f.type LIKE '{"is":"link",%' AND (f.list_id IS NULL OR own.deleted=0)
       ORDER BY f.number`,
    ),
  ).flatMap((field) =>
    field.type.is === 'link' && field.type.brings_messages !== false
      ? [{ ...field, type: field.type }]
      : [],
  );
/** All of them that somebody can see, also those without a mark. */
export const date_fields = (sql: ReadSql): KnownField[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(
      `${FIELDS} LEFT JOIN notebook_lists own ON own.list_id=f.list_id
       WHERE f.deleted=0 AND f.type LIKE '{"is":"date",%' AND (f.list_id IS NULL OR own.deleted=0)
       ORDER BY f.number`,
    ),
  );
export const field_with_id = (sql: ReadSql, id: string): KnownField | null =>
  fields_with_ids(sql, [id])[0] ?? null;
/** What a screen gets. */
export const shown_field = (field: KnownField): Field => ({
  ...field,
  choices: field.choices.map(({ made_from: _words, ...choice }) => choice),
});

export function add_field(
  tx: TransactionSql,
  id: string,
  field: FieldSettings & {
    readonly list_id: string | null;
    readonly choices: readonly (ChoiceSettings & { readonly id: string })[];
  },
): void {
  tx.run('INSERT INTO notebook_fields(field_id,name,type,list_id) VALUES (?,?,?,?)', [
    id,
    field.name,
    JSON.stringify(field.type),
    field.list_id,
  ]);
  for (const choice of field.choices) add_choice(tx, id, choice);
}
export function save_field(
  tx: TransactionSql,
  { id, name, type, list_id, deleted }: Omit<KnownField, 'choices'>,
): void {
  tx.run('UPDATE notebook_fields SET name=?,type=?,list_id=?,deleted=? WHERE field_id=?', [
    name,
    JSON.stringify(type),
    list_id,
    deleted ? 1 : 0,
    id,
  ]);
}
export const name_field = (tx: TransactionSql, id: string, name: string): void =>
  void tx.run('UPDATE notebook_fields SET name=? WHERE field_id=?', [name, id]);

// ---- The other side of a link ------------------------------------------------------------------

/** It keeps the name that a person gave it. True if the home makes it for the first time. */
export function show_back_side(
  tx: TransactionSql,
  id: string,
  type: Extract<FieldType, { is: 'link_back' }>,
  list_id: string,
): boolean {
  const text = JSON.stringify(type);
  const { changes } = tx.run('UPDATE notebook_fields SET type=?,deleted=0 WHERE field_id=?', [
    text,
    id,
  ]);
  if (changes) return false;
  tx.run(`INSERT INTO notebook_fields(field_id,name,type,list_id) VALUES (?,'',?,?)`, [
    id,
    text,
    list_id,
  ]);
  return true;
}
export const hide_back_side = (tx: TransactionSql, id: string): void =>
  void tx.run('UPDATE notebook_fields SET deleted=1 WHERE field_id=?', [id]);
export function drop_field(tx: TransactionSql, id: string): void {
  tx.run('DELETE FROM notebook_choices WHERE field_id=?', [id]);
  tx.run('DELETE FROM notebook_choices_reached WHERE field_id=?', [id]);
  tx.run('DELETE FROM notebook_fields WHERE field_id=?', [id]);
}

/** Null if no field has it. A deleted one keeps its row, so it comes back to its old place. */
export const choice_row = (
  sql: ReadSql,
  choice_id: string,
): { field_id: string; deleted: 0 | 1 } | null =>
  sql.get<{ field_id: string; deleted: 0 | 1 }>(
    'SELECT field_id,deleted FROM notebook_choices WHERE choice_id=?',
    [choice_id],
  ) ?? null;
/** As the last one. */
export function add_choice(
  tx: TransactionSql,
  field_id: string,
  { id, name, colour, ends_here }: ChoiceSettings & { readonly id: string },
  made_from: string | null = null,
): void {
  const last = tx.get<{ place: string | null }>(
    'SELECT max(place) AS place FROM notebook_choices WHERE field_id=?',
    [field_id],
  )!;
  tx.run(
    `INSERT INTO notebook_choices(choice_id,field_id,name,colour,ends_here,place,made_from)
     VALUES (?,?,?,?,?,?,?)`,
    [id, field_id, name, colour, ends_here ? 1 : 0, order_between(last.place, null), made_from],
  );
}
export function save_choice(
  tx: TransactionSql,
  choice_id: string,
  { name, colour, ends_here }: ChoiceSettings,
): void {
  tx.run('UPDATE notebook_choices SET name=?,colour=?,ends_here=?,deleted=0 WHERE choice_id=?', [
    name,
    colour,
    ends_here ? 1 : 0,
    choice_id,
  ]);
}
export const delete_choice = (tx: TransactionSql, choice_id: string): void =>
  void tx.run('UPDATE notebook_choices SET deleted=1 WHERE choice_id=?', [choice_id]);
export const place_choice = (tx: TransactionSql, choice_id: string, order: string): void =>
  void tx.run('UPDATE notebook_choices SET place=? WHERE choice_id=?', [order, choice_id]);
