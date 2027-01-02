import { randomUUID } from 'node:crypto';
import type { ReadSql } from '../../core/database/contracts.ts';
import {
  NOTEBOOK_ID,
  type ChoiceSettings,
  type FieldType,
  type NewField,
  type Place,
} from '../../shared/notebook.ts';
import type { Line } from '../../things/index.ts';
import * as data from '../data/fields.ts';
import {
  choice_has_pages,
  field_has_values,
  renew_contact_keys,
  words_in_field,
} from '../data/values.ts';
import { choice_with_words, same_words } from '../../shared/field_types.ts';
import * as form from '../logic/forms.ts';
import { order_between } from '../logic/order.ts';
import {
  gone,
  id_in,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';

/** The chart colors of the app, one after the other for choices that the home makes. */
const COLOURS = ['sky', 'ochre', 'violet', 'green', 'magenta', 'teal', 'orange', 'red'] as const;
/** More different words than this are no choices. The others stay as they were written. */
const MOST_CHOICES_FROM_WORDS = 30;

const settings = ({ name, colour, ends_here }: ChoiceSettings): ChoiceSettings => ({
  name,
  colour,
  ends_here,
});
function require_new_choice(sql: ReadSql, id: string): void {
  if (!NOTEBOOK_ID.test(id)) refuse('This id is not random.');
  if (data.choice_row(sql, id)) refuse('A choice with this id exists.');
}
function require_other_names(name: string, others: readonly { readonly name: string }[]): void {
  if (!name.trim()) refuse('A choice needs a name.');
  if (others.some((other) => same_words(other.name, name)))
    refuse(`This field has the choice "${name}" already.`);
}

export const field_thing: Made = {
  read: form.new_field,
  now(sql, id): NewField | null {
    const field = data.field_with_id(sql, id);
    if (!field) return null;
    const choices = field.choices.map((choice) => ({ id: choice.id, ...settings(choice) }));
    return { name: field.name, type: field.type, list_id: field.list_id, choices };
  },
  make({ tx }, id, raw) {
    const wants = form.new_field(raw);
    if (wants.list_id !== null) refuse('This list is gone.');
    const choices = wants.choices.map((choice) => ({ ...choice, id: choice.id ?? randomUUID() }));
    for (const [at, choice] of choices.entries()) {
      require_new_choice(tx, choice.id);
      require_other_names(choice.name, choices.slice(0, at));
    }
    const field = { ...wants, choices };
    data.add_field(tx, id, field);
    return field;
  },
  take_away({ tx }, id) {
    if (field_has_values(tx, id)) refuse('Pages have a value in this field.');
    data.drop_field(tx, id);
  },
};

export function change_of_field(writing: Writing, id: string, name: string): Property {
  const { tx } = writing;
  const field = data.field_with_id(tx, id) ?? gone();
  const choice_id = id_in(name, 'choice');
  if (choice_id !== null) return choice_property(writing, field, choice_id) as Property;
  const placed = id_in(name, 'place_of_choice');
  if (placed !== null) return choice_place(writing, field, placed) as Property;
  switch (name) {
    case 'name':
      return {
        now: field.name,
        read: form.text,
        write(wants) {
          data.save_field(tx, { ...field, name: wants as string });
          return { after: wants };
        },
      };
    case 'deleted':
      return {
        now: field.deleted,
        what: field.deleted ? 'brought_back' : 'deleted',
        read: form.yes_or_no,
        write(wants) {
          data.save_field(tx, { ...field, deleted: wants as boolean });
          return { after: wants };
        },
      };
    case 'type':
      return {
        now: field.type,
        read: form.field_type,
        write(wants) {
          const type = wants as FieldType;
          data.save_field(tx, { ...field, type });
          renew_contact_keys(tx, id, field.type, type);
          return { after: type, more_lines: choices_from_words(writing, field, type) };
        },
      };
    default:
      return unknown_property(name);
  }
}

function choice_property(
  { tx, change }: Writing,
  field: data.KnownField,
  choice_id: string,
): Property<ChoiceSettings | null> {
  const choice = field.choices.find(({ id }) => id === choice_id);
  return {
    now: choice ? settings(choice) : null,
    what: choice ? (change.wants === null ? 'deleted' : 'changed') : 'made',
    read: form.or_null(form.choice),
    write(wants) {
      if (wants === null) {
        if (change.way_back && choice_has_pages(tx, field.id, choice_id))
          refuse('Pages have this choice.');
        data.delete_choice(tx, choice_id);
        return { after: null };
      }
      require_other_names(
        wants.name,
        field.choices.filter(({ id }) => id !== choice_id),
      );
      const deleted = data.choice_row(tx, choice_id)?.field_id === field.id;
      if (choice || deleted) data.save_choice(tx, choice_id, wants);
      else {
        require_new_choice(tx, choice_id);
        data.add_choice(tx, field.id, { id: choice_id, ...wants });
      }
      return { after: wants };
    },
  };
}
function choice_place({ tx }: Writing, field: data.KnownField, choice_id: string): Property<Place> {
  const choice = field.choices.find(({ id }) => id === choice_id) ?? gone();
  return {
    now: { order: choice.order },
    what: 'moved',
    read: form.place,
    write(wants) {
      const others = field.choices.filter(({ id }) => id !== choice_id);
      const order = 'order' in wants ? wants.order : order_before(others, wants.before);
      data.place_choice(tx, choice_id, order);
      return { after: { order } };
    },
  };
}
function order_before(
  others: readonly { readonly id: string; readonly order: string }[],
  before: string | null,
): string {
  const high = others.find(({ id }) => id === before)?.order ?? null;
  const low = others.findLast(({ order }) => high === null || order < high)?.order ?? null;
  return order_between(low, high);
}
/** A new type `choice` takes its choices from the words that stand there. No value moves. */
function choices_from_words(
  { tx, change }: Writing,
  field: data.KnownField,
  type: FieldType,
): Line[] {
  if (type.is !== 'choice' || change.way_back) return [];
  const taken: { readonly name: string; readonly made_from?: string | null }[] = [...field.choices];
  const lines: Line[] = [];
  for (const words of words_in_field(tx, field.id)) {
    if (lines.length === MOST_CHOICES_FROM_WORDS) break;
    if (choice_with_words(taken, words)) continue;
    const id = randomUUID();
    const name = words.trim();
    const choice = { name, colour: COLOURS[taken.length % COLOURS.length]!, ends_here: false };
    data.add_choice(tx, field.id, { id, ...choice }, name);
    taken.push({ name, made_from: name });
    lines.push({
      change: change.number,
      what: 'made',
      about: [{ kind: 'field', id: field.id, part: null, field: `choice:${id}` }],
      before: null,
      after: choice,
    });
  }
  return lines;
}
