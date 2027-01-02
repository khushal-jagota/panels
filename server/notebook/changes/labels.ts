import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { LabelSettings, RowSource } from '../../shared/notebook.ts';
import { fields_with_ids } from '../data/fields.ts';
import { put_column } from '../data/lists.ts';
import {
  add_label,
  delete_label,
  label_was_there,
  label_with_id,
  save_label,
} from '../data/labels.ts';
import { given_field } from '../handed_in.ts';
import * as form from '../logic/forms.ts';
import { column_property } from './columns.ts';
import { add_first_view } from './views.ts';
import {
  gone,
  id_in,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';

function require_facts({ tx, parts }: Writing, ids: readonly string[]): void {
  const own = ids.filter((id) => !given_field(parts, id));
  const facts = fields_with_ids(tx, own).filter(({ list_id }) => list_id === null);
  if (facts.length !== own.length) refuse('A label starts only with fields of all pages.');
}
function settings(sql: ReadSql, id: string): LabelSettings | null {
  const label = label_with_id(sql, id);
  return label && { name: label.name, icon: label.icon, facts: label.facts };
}
/** Its list starts with its facts as columns. One that comes back still has its own. */
export function make_label(tx: TransactionSql, id: string, label: LabelSettings): void {
  const of: RowSource = { kind: 'label', id };
  const is_new = !label_was_there(tx, id);
  add_label(tx, id, label);
  if (!is_new) return;
  for (const fact of label.facts) put_column(tx, id, fact, { before: null });
  add_first_view(tx, of);
}
export const label_thing: Made = {
  read: form.label,
  now: settings,
  make(writing, id, raw) {
    const label = form.label(raw);
    require_facts(writing, label.facts);
    make_label(writing.tx, id, label);
    return { after: label };
  },
  take_away: ({ tx }, id) => delete_label(tx, id),
};
export function change_of_label(writing: Writing, id: string, name: string): Property {
  const { tx } = writing;
  const label = settings(tx, id) ?? gone();
  const column = id_in(name, 'column');
  if (column !== null) return column_property(writing, { kind: 'label', id }, column) as Property;
  const property = <Name extends keyof LabelSettings>(
    which: Name,
    read: form.Form<LabelSettings[Name]>,
  ): Property<LabelSettings[Name]> => ({
    now: label[which],
    read,
    write(wants) {
      const after = { ...label, [which]: wants };
      if (which === 'facts') require_facts(writing, after.facts);
      save_label(tx, id, after);
      return { after: wants };
    },
  });
  if (name === 'name' || name === 'icon') return property(name, form.text) as Property;
  if (name === 'facts') return property(name, form.many(form.text)) as Property;
  return unknown_property(name);
}
