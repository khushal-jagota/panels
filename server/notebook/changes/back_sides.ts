/**
 * A field that links only to one list shows on the pages of that list too. The home makes, hides and
 * brings back that other side with the field. Its id comes from the field, so it is always the same.
 */
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { FieldType } from '../../shared/notebook.ts';
import { hide_back_side, show_back_side, type KnownField } from '../data/fields.ts';
import { put_column } from '../data/lists.ts';
import { id_from } from '../logic/ids.ts';

export const back_side_id = (field_id: string, list_id: string): string =>
  id_from('link_back', field_id, list_id);
/** The one list to which the field links, or null. */
export const only_list = (type: FieldType): string | null =>
  type.is === 'link' && type.only?.is === 'list' ? type.only.list_id : null;
const shown_in = (field: KnownField | null): string | null =>
  field && !field.deleted ? only_list(field.type) : null;

/** After each change of a field. Null: it was not there, or is gone. */
export function renew_back_side(
  tx: TransactionSql,
  before: KnownField | null,
  after: KnownField | null,
): void {
  const id = (after ?? before)!.id;
  const [was, is] = [shown_in(before), shown_in(after)];
  if (was !== null && was !== is) hide_back_side(tx, back_side_id(id, was));
  if (is === null) return;
  const back = back_side_id(id, is);
  const type = { is: 'link_back', field_id: id, list_id: after!.list_id } as const;
  if (show_back_side(tx, back, type, is)) put_column(tx, is, back, { before: null });
}
