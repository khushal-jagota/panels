import type { ReadSql } from '../core/database/contracts.ts';
import type { Description, Kind } from '../things/index.ts';
import { fields_with_ids } from './data/fields.ts';
import { all_labels } from './data/labels.ts';
import { all_lists, view_with_id } from './data/lists.ts';
import { pages_with_ids } from './data/pages.ts';

interface Named {
  readonly id: string;
  readonly name: string;
  readonly line: string;
}
const kind = (name: string, find: (sql: ReadSql, ids: readonly string[]) => Named[]): Kind => ({
  name,
  describe(sql, _viewer, ids) {
    const answers = new Map<string, Description>(ids.map((id) => [id, { is: 'gone' }]));
    for (const { id, name, line } of find(sql, ids))
      answers.set(id, { is: 'there', name: name || 'Untitled', line });
    return answers;
  },
  can_see: (_sql, _viewer, ids) => new Set(ids),
});
export const page_kind = kind('Page', (sql, ids) => {
  const labels = new Map(all_labels(sql).map(({ id, name }) => [id, name]));
  return pages_with_ids(sql, ids).map(({ page_id, name, label_id }) => ({
    id: page_id,
    name,
    line: labels.get(label_id ?? '') ?? 'Page',
  }));
});
export const list_kind = kind('List', (sql, ids) =>
  all_lists(sql)
    .filter(({ id }) => ids.includes(id))
    .map(({ id, name }) => ({ id, name: name || 'Untitled list', line: 'List' })),
);
export const label_kind = kind('Label', (sql, ids) =>
  all_labels(sql)
    .filter(({ id }) => ids.includes(id))
    .map(({ id, name }) => ({ id, name, line: 'Label' })),
);
/** A field or a view has no address: nobody opens it. The history of changes names it. */
export const field_kind = kind('Field', (sql, ids) =>
  fields_with_ids(sql, ids).map(({ id, name }) => ({ id, name, line: 'Field' })),
);
export const view_kind = kind('View', (sql, ids) =>
  ids.flatMap((id) => {
    const view = view_with_id(sql, id);
    return view ? [{ id, name: view.name, line: 'View' }] : [];
  }),
);
