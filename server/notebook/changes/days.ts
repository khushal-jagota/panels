/**
 * Which pages have another day or mark after a change. The part that keeps the reminders hears it in
 * the same write, and asks for the days of these pages again.
 */
import { fields_of_lists, type KnownField } from '../data/fields.ts';
import { pages_of } from '../data/lists.ts';
import { values_of_field } from '../data/values.ts';
import { is_marked, read_marked_days } from '../marked_days.ts';
import type { Writing } from './contracts.ts';

export function note_value({ days }: Writing, field: KnownField, page_id: string): void {
  if (is_marked(field)) days.add(page_id);
}
export function note_field(
  { tx, days }: Writing,
  before: KnownField | null,
  after: KnownField,
): void {
  const mark = (field: KnownField | null) =>
    field && is_marked(field) ? JSON.stringify([field.type, field.list_id]) : null;
  if (mark(before) === mark(after)) return;
  for (const { page_id } of values_of_field(tx, after.id, null)) days.add(page_id);
}
/** Before the page goes away. */
export function note_page({ tx, days }: Writing, page_id: string): void {
  if (read_marked_days(tx, [page_id]).length) days.add(page_id);
}
/** When these pages come into the list or go out. */
export function note_rows({ tx, days }: Writing, list_id: string, page_ids?: readonly string[]) {
  if (!fields_of_lists(tx, [list_id]).some(is_marked)) return;
  for (const id of page_ids ?? pages_of(tx, { kind: 'list', id: list_id })) days.add(id);
}
