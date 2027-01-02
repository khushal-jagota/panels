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
  return rows.map(({ field_id, name, type, list_id, deleted }) => ({
    id: field_id,
    name,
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
    writer: 'notebook',
    deleted: deleted === 1,
  }));
}
const COLUMNS = 'field_id,name,type,list_id,deleted';
/** The fields of all pages, the oldest first. */
export const all_facts = (sql: ReadSql): KnownField[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(
      `SELECT ${COLUMNS} FROM notebook_fields WHERE list_id IS NULL AND deleted=0 ORDER BY number`,
    ),
  );
export const fields_with_ids = (sql: ReadSql, ids: readonly string[]): KnownField[] =>
  with_choices(
    sql,
    sql.all<FieldRow>(
      `SELECT ${COLUMNS} FROM notebook_fields
       WHERE field_id IN (SELECT value FROM json_each(?)) ORDER BY number`,
      [JSON.stringify(ids)],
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
  { id, name, type, deleted }: Omit<KnownField, 'choices'>,
): void {
  tx.run('UPDATE notebook_fields SET name=?,type=?,deleted=? WHERE field_id=?', [
    name,
    JSON.stringify(type),
    deleted ? 1 : 0,
    id,
  ]);
}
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
