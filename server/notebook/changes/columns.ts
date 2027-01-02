/** A field that shows in a list, or in the list of a label. */
import type { Place, RowSource } from '../../shared/notebook.ts';
import { field_with_id } from '../data/fields.ts';
import { column_order, hide_column, put_column } from '../data/lists.ts';
import * as form from '../logic/forms.ts';
import { given_field } from '../handed_in.ts';
import { refuse, type Property, type Writing } from './contracts.ts';

export function column_property(
  { tx, parts }: Writing,
  of: RowSource,
  field_id: string,
): Property<Place | null> {
  const order = column_order(tx, of.id, field_id);
  return {
    now: order === null ? null : { order },
    what: 'moved',
    read: form.or_null(form.place),
    write(wants) {
      if (wants === null) {
        hide_column(tx, of.id, field_id);
        return { after: null };
      }
      const field =
        field_with_id(tx, field_id) ??
        given_field(parts, field_id) ??
        refuse('This field is gone.');
      if (field.list_id !== null && field.list_id !== of.id)
        refuse('This field belongs to another list.');
      return { after: { order: put_column(tx, of.id, field_id, wants) } };
    },
  };
}
