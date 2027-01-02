import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { FieldType, Value } from '../../shared/notebook.ts';
import { same_form } from '../../shared/contact_addresses.ts';

interface ValueRow {
  page_id: string;
  field_id: string;
  form: 'written' | 'choice' | 'checked';
  content: string | null;
  since: number;
}
export interface SavedValue {
  readonly page_id: string;
  readonly field_id: string;
  readonly value: Value;
  /** In seconds. */
  readonly since: number;
}
const value_of = ({ form, content }: Pick<ValueRow, 'form' | 'content'>): Value =>
  form === 'written'
    ? { is: form, words: content! }
    : form === 'choice'
      ? { is: form, choice_id: content! }
      : { is: form };

export const values_of_pages = (sql: ReadSql, page_ids: readonly string[]): SavedValue[] =>
  sql
    .all<ValueRow>(
      `SELECT page_id,field_id,form,content,since FROM notebook_values
       WHERE page_id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(page_ids)],
    )
    .map((row) => ({
      page_id: row.page_id,
      field_id: row.field_id,
      value: value_of(row),
      since: row.since,
    }));
/** What somebody wrote in one field. Null asks for all pages. */
export const values_of_field = (
  sql: ReadSql,
  field_id: string,
  page_ids: readonly string[] | null,
): { page_id: string; value: Value; since: number }[] =>
  sql
    .all<ValueRow>(
      `SELECT page_id,form,content,since FROM notebook_values WHERE field_id=?
       ${page_ids ? 'AND page_id IN (SELECT value FROM json_each(?))' : ''}`,
      page_ids ? [field_id, JSON.stringify(page_ids)] : [field_id],
    )
    .map((row) => ({ page_id: row.page_id, value: value_of(row), since: row.since }));
/** For a long list: each value with the place of its page in the JSON list of ids. */
export function values_at(
  sql: ReadSql,
  field_id: string,
  page_ids: string,
  each: (at: number, value: Value) => void,
): void {
  const rows = sql.all<Pick<ValueRow, 'form' | 'content'> & { at: number }>(
    `SELECT i.key AS at,v.form,v.content FROM json_each(?) i
     CROSS JOIN notebook_values v ON v.field_id=? AND v.page_id=i.value`,
    [page_ids, field_id],
  );
  for (const row of rows) each(row.at, value_of(row));
}
export function value_at(sql: ReadSql, page_id: string, field_id: string): Value | null {
  const row = sql.get<Pick<ValueRow, 'form' | 'content'>>(
    'SELECT form,content FROM notebook_values WHERE page_id=? AND field_id=?',
    [page_id, field_id],
  );
  return row ? value_of(row) : null;
}
export const field_has_values = (sql: ReadSql, field_id: string): boolean =>
  sql.get('SELECT 1 FROM notebook_values WHERE field_id=? LIMIT 1', [field_id]) !== undefined;
export const choice_has_pages = (sql: ReadSql, field_id: string, choice_id: string): boolean =>
  sql.get(
    `SELECT 1 FROM notebook_values WHERE field_id=? AND form='choice' AND content=? LIMIT 1`,
    [field_id, choice_id],
  ) !== undefined;
/** Each different text in this field, the one of most pages first. */
export const words_in_field = (sql: ReadSql, field_id: string): string[] =>
  sql
    .all<{ content: string }>(
      `SELECT content FROM notebook_values WHERE field_id=? AND form='written'
       GROUP BY content ORDER BY count(*) DESC,content`,
      [field_id],
    )
    .map(({ content }) => content);

/**
 * What stands beside a value of a field for mail or phone, to find its page. Null: nothing, such as
 * for a number with no country. What is no address at all is compared as text.
 */
export function contact_key(words: string): string | null {
  const form = same_form(words);
  if (form.kind === 'mail' || form.kind === 'phone') return form.key;
  return form.kind === 'neither' ? `text ${words.trim().toLowerCase()}` : null;
}
const has_contacts = (type: FieldType): boolean => type.is === 'mail' || type.is === 'phone';
const key_in = (type: FieldType, value: Value): string | null =>
  value.is === 'written' && has_contacts(type) ? contact_key(value.words) : null;

export function save_value(
  tx: TransactionSql,
  page_id: string,
  field: { readonly id: string; readonly type: FieldType },
  value: Value | null,
  since: number,
): void {
  if (value === null) {
    tx.run('DELETE FROM notebook_values WHERE page_id=? AND field_id=?', [page_id, field.id]);
    return;
  }
  const content =
    value.is === 'written' ? value.words : value.is === 'choice' ? value.choice_id : null;
  tx.run(
    `INSERT INTO notebook_values(page_id,field_id,form,content,contact_key,since)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(page_id,field_id) DO UPDATE SET form=excluded.form,content=excluded.content,
       contact_key=excluded.contact_key,since=excluded.since`,
    [page_id, field.id, value.is, content, key_in(field.type, value), since],
  );
}
/** After a new type: only a field for mail or phone finds its pages by address. */
export function renew_contact_keys(
  tx: TransactionSql,
  field_id: string,
  before: FieldType,
  after: FieldType,
): void {
  if (has_contacts(before) === has_contacts(after)) return;
  if (!has_contacts(after)) {
    tx.run('UPDATE notebook_values SET contact_key=NULL WHERE field_id=?', [field_id]);
    return;
  }
  for (const words of words_in_field(tx, field_id))
    tx.run(
      `UPDATE notebook_values SET contact_key=? WHERE field_id=? AND form='written' AND content=?`,
      [contact_key(words), field_id, words],
    );
}
export const values_with_key = (
  sql: ReadSql,
  key: string,
): { page_id: string; field_id: string }[] =>
  sql.all(
    `SELECT v.page_id,v.field_id FROM notebook_values v
     JOIN notebook_fields f ON f.field_id=v.field_id AND f.deleted=0
     WHERE v.contact_key=? ORDER BY v.page_id,v.field_id`,
    [key],
  );

// ---- When a page reached a choice --------------------------------------------------------------

export function note_reached(
  tx: TransactionSql,
  page_id: string,
  field_id: string,
  choice_id: string,
  act_id: string,
  at: number,
): void {
  tx.run(
    `INSERT INTO notebook_choices_reached(page_id,field_id,choice_id,act_id,reached_at)
     VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET reached_at=excluded.reached_at`,
    [page_id, field_id, choice_id, act_id, at],
  );
}
/** An undo takes back what its act reached. */
export const forget_reached = (
  tx: TransactionSql,
  page_id: string,
  field_id: string,
  act_id: string,
): void =>
  void tx.run('DELETE FROM notebook_choices_reached WHERE page_id=? AND field_id=? AND act_id=?', [
    page_id,
    field_id,
    act_id,
  ]);
/** The newest time for each choice. */
export const reached_choices = (
  sql: ReadSql,
  page_ids: readonly string[],
): { page_id: string; field_id: string; choice_id: string; at: number }[] =>
  sql.all(
    `SELECT page_id,field_id,choice_id,max(reached_at) AS at FROM notebook_choices_reached
     WHERE page_id IN (SELECT value FROM json_each(?)) GROUP BY page_id,field_id,choice_id`,
    [JSON.stringify(page_ids)],
  );
/** For the copy of a list. `choices` has the new id of each choice. */
export function copy_values(
  tx: TransactionSql,
  from: string,
  to: string,
  choices: Readonly<Record<string, string>>,
): void {
  const ids = JSON.stringify(choices);
  tx.run(
    `INSERT INTO notebook_values(page_id,field_id,form,content,contact_key,since)
     SELECT page_id,?,form,
       CASE form WHEN 'choice' THEN coalesce((SELECT value FROM json_each(?) WHERE key=content),content)
         ELSE content END,contact_key,since
     FROM notebook_values WHERE field_id=?`,
    [to, ids, from],
  );
  tx.run(
    `INSERT INTO notebook_choices_reached(page_id,field_id,choice_id,act_id,reached_at)
     SELECT page_id,?,c.value,act_id,reached_at FROM notebook_choices_reached r
     JOIN json_each(?) c ON c.key=r.choice_id WHERE r.field_id=?`,
    [to, ids, from],
  );
}
/** Before a field goes for good. */
export const drop_values_of_field = (tx: TransactionSql, field_id: string): void =>
  void tx.run('DELETE FROM notebook_values WHERE field_id=?', [field_id]);
export function drop_values(tx: TransactionSql, page_id: string): void {
  tx.run('DELETE FROM notebook_values WHERE page_id=?', [page_id]);
  tx.run('DELETE FROM notebook_choices_reached WHERE page_id=?', [page_id]);
}
