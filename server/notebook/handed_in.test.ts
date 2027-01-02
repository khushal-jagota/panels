import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FIRST_LABELS,
  type Field,
  type FieldType,
  type NotebookChange,
  type RowsAnswer,
  type RowsQuestion,
  type Value,
} from '../shared/notebook.ts';
import { notebook_parts } from '../notebook_parts.ts';
import { notebook, type GivenField, type LinkedDate, type NotebookParts } from './index.ts';
import { about, act, home, mira, new_page, read, set, words } from './testing/home.ts';

const END = { before: null };
const ids = (count: number): string[] => Array.from({ length: count }, () => randomUUID());
const list_with = (
  id: string,
  fields: readonly (Pick<Field, 'id'> & { type: FieldType })[],
): NotebookChange => ({
  writer: 'notebook',
  about: about('list', id, null),
  saw: null,
  wants: {
    name: 'Jobs',
    new_pages_get: null,
    fields: fields.map((field) => ({ ...field, name: 'Field', choices: [] })),
    views: [],
  },
});
const rows_of = (list_id: string) => [{ list_id, place: END }];
const names = ({ rows }: RowsAnswer): string[] =>
  rows.is === 'table' ? rows.rows.map(({ name }) => name) : [];
/** What another part gives, as the test sets it. */
function given(parts: Partial<NotebookParts>) {
  const all = home({ ...notebook_parts, ...parts });
  const everything = { ...notebook_parts, ...parts };
  const ask = (of: RowsQuestion['of'], more: Partial<RowsQuestion> = {}): RowsAnswer =>
    all.database.read((sql) =>
      read(
        sql,
        'rows',
        {
          of,
          filters: [],
          sort: null,
          window: { is: 'table', from: 0, count: 50 },
          time_zone: 'Europe/Berlin',
          ...more,
        },
        everything,
      ),
    );
  return { ...all, ask, parts: everything };
}
const change = (kind: 'field' | 'label', id: string, field: string, saw: any, wants: any) =>
  ({ writer: 'notebook', about: about(kind, id, field), saw, wants }) as NotebookChange;

it('shows, sorts and filters a field of another part, and says until when that holds', async () => {
  const [ana, leo, kim] = ids(3) as [string, string, string];
  const contact: GivenField = {
    id: 'people.last_contact',
    name: 'Last contact',
    type: { is: 'date', every_year: false, remind_on_the_day: false },
    choices: [],
    writer: null,
    revision: () => 1,
    values: () =>
      new Map([
        // In Berlin this is on the 12th.
        [
          ana,
          {
            means: { is: 'moment', at: '2027-01-11T23:30:00Z' },
            value: null,
            until: '2027-01-20T10:00:00Z',
          },
        ],
        [leo, { means: { is: 'day', day: '2027-01-12' }, value: null, until: null }],
        // Empty until the first meeting is over.
        [kim, { means: null, value: null, until: '2027-01-15T09:00:00Z' }],
      ]),
  };
  const { send, answers, database, ask, parts } = given({ given_fields: [contact] });
  const label_id = FIRST_LABELS.person;
  const of = { kind: 'label', id: label_id } as const;
  await send([
    new_page(ana, 'Ana', { label_id }),
    new_page(leo, 'Leo', { label_id }),
    new_page(kim, 'Kim', { label_id }),
  ]);
  const sort = { field_id: contact.id, down: true };
  expect(names(ask(of, { sort }))).toEqual(['Ana', 'Leo', 'Kim']);
  const test = { is: 'days', from: '2027-01-12', to: '2027-01-12' } as const;
  const filters = [{ field_id: contact.id, test, or_empty: false }];
  // The time of the empty one counts too, though it does not pass.
  expect(ask(of, { filters })).toMatchObject({ total: 2, holds_until: '2027-01-15T09:00:00Z' });
  expect(ask(of).holds_until).toBeNull();
  const column = change('label', label_id, `column:${contact.id}`, null, END);
  await send([column]);
  expect(await answers([set(ana, contact.id, null, words('today'))])).toEqual(['refused']);
  const { rows } = ask(of, { window: { is: 'table', from: 1, count: 1 } });
  expect(rows).toMatchObject({ rows: [{ values: { [contact.id]: { value: null } } }] });
  database.read((sql) => {
    const { pages, fields } = read(sql, 'pages', { page_ids: [ana] }, parts);
    expect(pages[0]!.values[contact.id]).toMatchObject({ means: { is: 'moment' }, since: null });
    expect(fields.map(({ id }) => id)).toContain(contact.id);
    expect(notebook.read(sql, mira, [ana])[0]!.values).toEqual({});
  });
});

it('takes the date from the linked event: the next one, or else the last', async () => {
  const day = (at: string, until: string | null): LinkedDate => ({
    means: { is: 'day', day: at },
    until,
  });
  const dates: Record<string, LinkedDate> = {
    past: day('2027-01-04', null),
    older: day('2026-12-30', null),
    late: {
      means: { is: 'moment', at: '2027-01-31T23:30:00Z' },
      until: '2027-02-01T01:00:00Z',
    },
    soon: day('2027-01-14', '2027-01-14T23:00:00Z'),
  };
  const event = {
    dates: (_reading: unknown, things: readonly { id: string }[]) =>
      things.map(({ id }) => dates[id] ?? null),
    revision: () => 1,
  };
  const { send, answers, ask, page } = given({ linked_dates: { event } });
  const [jobs, link, date, both, over, plain, late] = ids(7) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const links = (...of: string[]): Value => ({
    is: 'links',
    to: of.map((id) => ({ kind: 'event', id, part: null })),
  });
  const shoot = (id: string, name: string, value?: Value) =>
    new_page(id, name, { in_lists: rows_of(jobs), values: value ? { [link]: value } : {} });
  const any: FieldType = { is: 'link', only: null, brings_messages: null };
  await send([
    list_with(jobs, [
      { id: link, type: any },
      { id: date, type: { is: 'linked_date', field_id: link } },
    ]),
    shoot(late, 'Late', links('late')),
    shoot(both, 'Both', links('past', 'late', 'soon')),
    shoot(over, 'Over', links('older', 'past', 'gone')),
    shoot(plain, 'Plain'),
  ]);
  const of = { kind: 'list', id: jobs } as const;
  const answer = ask(of, { sort: { field_id: date, down: false } });
  expect(names(answer)).toEqual(['Over', 'Both', 'Late', 'Plain']);
  expect(answer.holds_until).toBe('2027-01-14T23:00:00Z');
  // In Berlin it starts in February.
  const window = {
    is: 'calendar',
    by: date,
    from: '2027-02-01',
    to: '2027-02-28',
    count: 5,
  } as const;
  expect(ask(of, { window }).rows).toMatchObject({
    days: [{ day: '2027-02-01', rows: [{ name: 'Late' }] }],
    no_day: { total: 1 },
    before: { name: 'Both', day: '2027-01-14' },
  });
  expect(await answers([set(plain, date, null, words('2027-01-01'))])).toEqual(['refused']);
  const text = change('field', date, 'type', { is: 'linked_date', field_id: link }, { is: 'text' });
  const wrong = change(
    'field',
    date,
    'type',
    { is: 'text' },
    { is: 'linked_date', field_id: date },
  );
  await send([text]);
  expect(await answers([wrong])).toEqual(['refused']);
  expect(page(both).values).not.toHaveProperty(date);
  await send([
    change('field', date, 'type', { is: 'text' }, { is: 'linked_date', field_id: link }),
  ]);
  // The date of a copy follows the field of the copy.
  const copy = randomUUID();
  await send([
    {
      writer: 'notebook',
      about: about('list', copy, null),
      saw: null,
      wants: { name: 'Copy', new_pages_get: null, fields: [], views: [], copy_of: jobs },
    },
    change('field', link, 'deleted', false, true),
  ]);
  const shown = ask({ kind: 'list', id: copy }).rows;
  const values = shown.is === 'table' ? Object.values(shown.rows[0]!.values) : [];
  expect(values.map(({ means }) => means.is)).toEqual(['links', 'moment']);
  expect(ask(of).holds_until).toBeNull();
});

describe('a date with "Remind me on the day"', () => {
  it('says in the same write which pages to ask for again', async () => {
    const heard: string[][] = [];
    const { send, undo, page, database } = given({
      days_changed: (_tx, page_ids) => void heard.push([...page_ids]),
    });
    const [flats, ends, porto, lisbon] = ids(4) as [string, string, string, string];
    const date = (remind_on_the_day: boolean, every_year = false) =>
      ({ is: 'date', every_year, remind_on_the_day }) as const;
    const flat = (id: string, name: string, day: string) =>
      new_page(id, name, { in_lists: rows_of(flats), values: { [ends]: words(day) } });
    const marked = (asked: string[] | null) =>
      database
        .read((sql) => notebook.marked_days(sql, mira, asked))
        .map(({ page_id, day, every_year }) => [page_id, day, every_year]);
    /** What the last changes said. */
    const said = () => heard.splice(0).flat();
    await send([
      list_with(flats, [{ id: ends, type: date(false) }]),
      flat(porto, 'Porto', '2027-03-01'),
    ]);
    expect([said(), marked(null)]).toEqual([[], []]);
    await send([change('field', ends, 'type', date(false), date(true))]);
    expect([said(), marked(null)]).toEqual([[porto], [[porto, '2027-03-01', false]]]);
    const made = act();
    await send([flat(lisbon, 'Lisbon', 'soon')], {}, made);
    await send([set(porto, ends, words('2027-03-01'), words('2027-04-01'))]);
    expect([said(), marked([porto, lisbon])]).toEqual([
      [lisbon, porto],
      [[porto, '2027-04-01', false]],
    ]);
    const row = (saw: any, wants: any): NotebookChange => ({
      writer: 'notebook',
      about: about('page', porto, `list:${flats}`),
      saw,
      wants,
    });
    await send([row({ order: page(porto).in_lists[0]!.order }, null)]);
    expect([said(), marked(null)]).toEqual([[porto], []]);
    await send([row(null, END), change('field', ends, 'type', date(true), date(true, true))]);
    expect(said().sort()).toEqual([porto, lisbon].sort());
    expect(marked([porto])).toEqual([[porto, '2027-04-01', true]]);
    await send([set(lisbon, ends, words('soon'), words('2027-05-01'))]);
    await send([set(lisbon, ends, words('2027-05-01'), words('soon'))]);
    expect(said()).toEqual([lisbon, lisbon]);
    expect(await undo(made, { kind: 'page', id: lisbon })).toEqual(['saved']);
    await send([change('field', ends, 'deleted', false, true)]);
    expect([said(), marked(null)]).toEqual([[porto], []]);
  });
});
