import type { ReadSql } from '../../core/database/contracts.ts';
import type { LabelSettings } from '../../shared/notebook.ts';
import { fields_with_ids } from '../data/fields.ts';
import { add_label, delete_label, label_with_id, save_label } from '../data/labels.ts';
import * as form from '../logic/forms.ts';
import {
  gone,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';

function require_facts(sql: ReadSql, ids: readonly string[]): void {
  const facts = fields_with_ids(sql, ids).filter(({ list_id }) => list_id === null);
  if (facts.length !== ids.length) refuse('A label starts only with fields of all pages.');
}
function settings(sql: ReadSql, id: string): LabelSettings | null {
  const label = label_with_id(sql, id);
  return label && { name: label.name, icon: label.icon, facts: label.facts };
}
export const label_thing: Made = {
  read: form.label,
  now: settings,
  make({ tx }, id, raw) {
    const label = form.label(raw);
    require_facts(tx, label.facts);
    add_label(tx, id, label);
    return label;
  },
  take_away: ({ tx }, id) => delete_label(tx, id),
};
export function change_of_label({ tx }: Writing, id: string, name: string): Property {
  const label = settings(tx, id) ?? gone();
  const property = <Name extends keyof LabelSettings>(
    which: Name,
    read: form.Form<LabelSettings[Name]>,
  ): Property<LabelSettings[Name]> => ({
    now: label[which],
    read,
    write(wants) {
      const after = { ...label, [which]: wants };
      if (which === 'facts') require_facts(tx, after.facts);
      save_label(tx, id, after);
      return { after: wants };
    },
  });
  if (name === 'name' || name === 'icon') return property(name, form.text) as Property;
  if (name === 'facts') return property(name, form.many(form.text)) as Property;
  return unknown_property(name);
}
