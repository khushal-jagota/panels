/** Dates with "Remind me on the day". Another part keeps the reminders and asks here for the days. */
import type { ReadSql } from '../core/database/contracts.ts';
import { meaning_of } from '../shared/field_types.ts';
import type { MarkedDay } from './contracts.ts';
import { date_fields, type KnownField } from './data/fields.ts';
import { pages_of, row_orders } from './data/lists.ts';
import { merged_pages, pages_that_stay } from './data/pages.ts';
import { values_of_field } from './data/values.ts';

export const is_marked = ({ deleted, type }: Pick<KnownField, 'deleted' | 'type'>): boolean =>
  !deleted && type.is === 'date' && type.remind_on_the_day;

/** A page that left the list of the field has none. */
export function read_marked_days(sql: ReadSql, page_ids: readonly string[] | null): MarkedDay[] {
  const merged = merged_pages(sql);
  const ids = page_ids && [...new Set(page_ids.map(pages_that_stay(sql, page_ids)))];
  return date_fields(sql)
    .filter(is_marked)
    .flatMap((field) => {
      const { type, list_id } = field;
      const values = values_of_field(sql, field.id, ids);
      const in_list =
        list_id === null
          ? null
          : row_orders(sql, list_id, ids ?? pages_of(sql, { kind: 'list', id: list_id }), merged);
      return values.flatMap(({ page_id, value }): MarkedDay[] => {
        const means = meaning_of(type, [], value);
        if (means?.is !== 'day' || merged.has(page_id)) return [];
        if (in_list && !in_list.has(page_id)) return [];
        const every_year = type.is === 'date' && type.every_year;
        return [
          { page_id, field_id: field.id, field_name: field.name, day: means.day, every_year },
        ];
      });
    });
}
