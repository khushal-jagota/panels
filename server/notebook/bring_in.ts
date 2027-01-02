/**
 * Brings a CSV file into a list, as one act of many short writes. The first half reads the home and
 * names all changes. Each id and each number comes from the act and the place in the file, so a
 * call that comes twice writes nothing twice.
 */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type {
  BringInTable,
  BroughtIn,
  NewField,
  NewPage,
  Place,
  Value,
} from '../shared/notebook.ts';
import { choice_with_words, meaning_of } from '../shared/field_types.ts';
import type { By, Change, Things } from '../things/index.ts';
import type { NotebookParts } from './contracts.ts';
import { list_with_id } from './data/lists.ts';
import { names_of_pages } from './data/pages.ts';
import { columns_shown, fields_for } from './lists.ts';
import { choice_from_words, MOST_CHOICES_FROM_WORDS } from './logic/choices.ts';
import { id_from } from './logic/ids.ts';
import { cells_of, guess_type, written } from './logic/tables.ts';
import type { KnownField } from './data/fields.ts';

/** So many rows go in with one write. All other work of the home waits for that. */
const ROWS_IN_ONE_WRITE = 50;
const END: Place = { before: null };

export interface Planned {
  readonly act_id: string;
  /** Each of these is one write. */
  readonly writes: readonly (readonly Change[])[];
  /** The change that puts a page into the list. It stops if the page stands there already. */
  readonly rows: readonly { readonly number: number; readonly page_id: string }[];
}
interface Into {
  readonly field: Pick<KnownField, 'id' | 'type'>;
  /** For a field that the file fills. */
  readonly changes: readonly Change[];
}

const folded = (words: string): string => words.trim().toLowerCase();
const change = (
  number: number,
  [kind, id, field]: readonly [string, string, string | null],
  wants: unknown,
): Change => ({
  number,
  writer: 'notebook',
  about: [{ kind, id, part: null, field }],
  saw: null,
  wants,
});

export function plan_bring_in(
  sql: ReadSql,
  { act_id, list_id, text, has_names }: BringInTable,
  parts: NotebookParts,
): Planned {
  if (!list_with_id(sql, list_id)) throw new PlannerError('not_found', 'this list is gone');
  const table = cells_of(text);
  const names = has_names ? (table.shift() ?? []) : [];
  const width = Math.max(names.length, ...table.map((row) => row.length));
  const columns = Array.from({ length: Math.max(width - 1, 0) }, (_, at) => at);
  const first_row = 2 * columns.length;
  const first_choice = first_row + table.length * (columns.length + 1);

  const of = { kind: 'list', id: list_id } as const;
  const known = fields_for(sql, of, parts).filter(
    ({ deleted, type, writer }) => !deleted && type.is !== 'link_back' && writer === 'notebook',
  );
  const shown = new Set(columns_shown(sql, [of], known)(list_id).map(({ field_id }) => field_id));
  const into = columns.map((at): Into => {
    const name = names[at + 1] || `Field ${at + 1}`;
    const words = table.map((row) => row[at + 1] ?? '');
    const field = known.find((one) => folded(one.name) === folded(name));
    if (!field) {
      const id = id_from(act_id, 'field', String(at));
      const { type, choices } = guess_type(words);
      const wants: NewField = {
        name,
        type,
        list_id,
        choices: choices.map((one) => ({ ...one, id: id_from(id, 'choice', folded(one.name)) })),
      };
      return { field: { id, type }, changes: [change(at, ['field', id, null], wants)] };
    }
    const column = shown.has(field.id)
      ? []
      : [change(columns.length + at, ['list', list_id, `column:${field.id}`], END)];
    const start = first_choice + at * MOST_CHOICES_FROM_WORDS;
    return { field, changes: [...column, ...new_choices(act_id, field, words, start)] };
  });

  const pages = new Map<string, string>();
  for (const { page_id, name } of names_of_pages(sql))
    if (!pages.has(folded(name))) pages.set(folded(name), page_id);
  const there = new Map(pages);
  const came = new Set<string>();
  const rows: { number: number; page_id: string }[] = [];
  const changes = table.map((row, at): Change[] => {
    const name = row[0]!;
    if (!name) return [];
    const number = first_row + at * (columns.length + 1);
    const new_id = id_from(act_id, 'page', folded(name));
    const page_id = pages.get(folded(name)) ?? new_id;
    pages.set(folded(name), page_id);
    const values = into.flatMap(({ field }, column) => {
      const value = value_of(field, row[column + 1] ?? '', there);
      return value ? [{ field_id: field.id, value, number: number + 1 + column }] : [];
    });
    const again = came.has(page_id);
    came.add(page_id);
    if (!again) rows.push({ number, page_id });
    if (page_id === new_id && !again) {
      const wants: NewPage = {
        name,
        place: { ...END, parent_id: null },
        in_lists: [{ list_id, place: END }],
        values: Object.fromEntries(values.map(({ field_id, value }) => [field_id, value])),
      };
      return [change(number, ['page', page_id, null], wants)];
    }
    // A field that holds something keeps it, because this change saw it empty.
    return [
      ...(again ? [] : [change(number, ['page', page_id, `list:${list_id}`], END)]),
      ...values.map((one) =>
        change(one.number, ['page', page_id, `value:${one.field_id}`], one.value),
      ),
    ];
  });
  const writes = [into.flatMap((one) => one.changes)];
  for (let at = 0; at < changes.length; at += ROWS_IN_ONE_WRITE)
    writes.push(changes.slice(at, at + ROWS_IN_ONE_WRITE).flat());
  return { act_id, writes, rows };
}
function new_choices(
  act_id: string,
  field: KnownField,
  words: readonly string[],
  start: number,
): Change[] {
  if (field.type.is !== 'choice') return [];
  const fresh = new Map(
    words
      .filter((one) => one && !choice_with_words(field.choices, one))
      .map((one) => [folded(one), one]),
  );
  return [...fresh]
    .slice(0, MOST_CHOICES_FROM_WORDS)
    .map(([key, one], at) =>
      change(
        start + at,
        ['field', field.id, `choice:${id_from(act_id, field.id, key)}`],
        choice_from_words(one, field.choices.length + at),
      ),
    );
}
/** Names of pages become links, and "yes" checks a box. All else stays as it stands in the file. */
function value_of(
  { type }: Into['field'],
  words: string,
  pages: ReadonlyMap<string, string>,
): Value | null {
  if (!words) return null;
  if (type.is === 'check') {
    const means = meaning_of(type, [], written(words));
    return means?.is === 'checked' ? { is: 'checked' } : null;
  }
  if (type.is === 'link') {
    const names = pages.has(folded(words)) ? [words] : words.split(',');
    const ids = names.map((name) => pages.get(folded(name)));
    if (ids.every((id) => id !== undefined))
      return { is: 'links', to: [...new Set(ids)].map((id) => ({ kind: 'page', id, part: null })) };
  }
  return written(words);
}

export async function bring_in(
  things: Things,
  by: By,
  { act_id, writes, rows }: Planned,
): Promise<BroughtIn> {
  const saved = new Set<number>();
  for (const [at, changes] of writes.entries()) {
    const open = at < writes.length - 1 ? ({ more_comes: true } as const) : {};
    for (const [number, answer] of await things.change({ id: act_id, by, ...open }, changes)) {
      if (answer.is === 'refused') throw new PlannerError('conflict', answer.why);
      if (answer.is === 'saved') saved.add(number);
    }
  }
  return { page_ids: rows.filter(({ number }) => saved.has(number)).map(({ page_id }) => page_id) };
}
