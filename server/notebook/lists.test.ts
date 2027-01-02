import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { AreaServices } from '../core/authority/register.ts';
import {
  BRING_IN_PATH,
  FIRST_FACTS,
  FIRST_LABELS,
  NAME_OF_PAGE,
  type FieldType,
  type NewList,
  type NotebookChange,
  type RowsAnswer,
  type RowsQuestion,
  type Value,
  type ViewSettings,
} from '../shared/notebook.ts';
import { becomes_one } from '../things/index.ts';
import { notebook } from './index.ts';
import { routes } from './routes.ts';
import { about, act, home, mira, new_page, read, set, words } from './testing/home.ts';

const { city, mail, birthday } = FIRST_FACTS;
const END = { before: null };
const field = (name: string, type: FieldType, id: string = randomUUID()) => ({
  id,
  name,
  type,
  choices: [],
});
const new_list = (id: string, name: string, more: Partial<NewList> = {}): NotebookChange => ({
  writer: 'notebook',
  about: about('list', id, null),
  saw: null,
  wants: { name, new_pages_get: null, fields: [], views: [], ...more },
});
const row = (list_id: string) => [{ list_id, place: END }];
const in_list = (page: string, list: string, saw: any, wants: any): NotebookChange => ({
  writer: 'notebook',
  about: about('page', page, `list:${list}`),
  saw,
  wants,
});
const links = (...ids: string[]): Value => ({
  is: 'links',
  to: ids.map((id) => ({ kind: 'page', id, part: null })),
});
const only = (list_id: string): FieldType => ({
  is: 'link',
  only: { is: 'list', list_id },
  brings_messages: null,
});

function lists() {
  const all = home();
  const { database } = all;
  const ask = (id: string, more: Partial<RowsQuestion> = {}): RowsAnswer =>
    database.read((sql) =>
      read(sql, 'rows', {
        of: { kind: 'list', id },
        filters: [],
        sort: null,
        window: { is: 'table', from: 0, count: 50 },
        time_zone: 'Europe/London',
        ...more,
      }),
    );
  const names = (id: string, more: Partial<RowsQuestion> = {}): string[] => {
    const { rows } = ask(id, more);
    return rows.is === 'table' ? rows.rows.map(({ name }) => name) : [];
  };
  const list = (id: string, kind: 'list' | 'label' = 'list') =>
    database.read((sql) => read(sql, 'list', { of: { kind, id } }));
  return { ...all, ask, names, list };
}

describe('pages in a list', () => {
  it('makes a page with its row and values at once, and keeps the values when it goes out', async () => {
    const { send, undo, page, tree, list, names, answers } = lists();
    const [flats, rent, porto, lisbon] = Array.from({ length: 4 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
    ];
    await send([
      new_list(flats, 'Flats', {
        new_pages_get: FIRST_LABELS.company,
        fields: [field('Rent', { is: 'money', currency: 'EUR' }, rent)],
      }),
    ]);
    expect(list(flats)).toMatchObject({
      list: { name: 'Flats', columns: [{ field_id: rent }] },
      views: [{ name: 'Table', shows: 'table' }],
    });
    const made = act();
    const values = { [rent]: words('€900'), [city]: words('Porto') };
    await send([new_page(porto, 'Porto flat', { in_lists: row(flats), values })], {}, made);
    await send([new_page(lisbon, 'Lisbon flat', { in_lists: row(flats), label_id: null })]);
    expect(page(porto)).toMatchObject({
      label_id: FIRST_LABELS.company,
      in_lists: [{ list_id: flats }],
      values: { [rent]: { means: { is: 'number', number: 900 } } },
    });
    // Both stand in their list, so the tree does not show them.
    expect([tree(), names(flats)]).toEqual([[], ['Porto flat', 'Lisbon flat']]);
    const { order } = page(porto).in_lists[0]!;
    await send([in_list(porto, flats, { order }, null)]);
    expect(page(porto).values).not.toHaveProperty(rent);
    await send([in_list(porto, flats, null, END)]);
    expect(names(flats)).toEqual(['Lisbon flat', 'Porto flat']);
    expect(page(porto).values[rent]!.value).toEqual(words('€900'));
    // It stands at another place than the one where somebody made it.
    expect(await undo(made, { kind: 'page', id: porto })).toEqual(['changed_since']);
    await send([in_list(porto, flats, page(porto).in_lists[0], { before: lisbon })]);
    expect(names(flats)).toEqual(['Porto flat', 'Lisbon flat']);
    const nowhere = new_page(randomUUID(), 'Lost', { in_lists: row(randomUUID()) });
    expect(await answers([nowhere])).toEqual(['refused']);
  });

  it('takes a list back with one undo and brings all of it again, but not over the pages of others', async () => {
    const { send, undo, names, list } = lists();
    const [flats, porto] = [randomUUID(), randomUUID()];
    const made = act();
    await send([new_list(flats, 'Flats', { fields: [field('Rent', { is: 'number' })] })], {}, made);
    await send([new_page(porto, 'Porto flat', { in_lists: row(flats) })]);
    const thing = { kind: 'list', id: flats };
    expect(await undo(made, thing)).toEqual(['stays']);
    const copy = randomUUID();
    const copied = act();
    await send([new_list(copy, 'Flats copy', { copy_of: flats })], {}, copied);
    expect(names(copy)).toEqual(['Porto flat']);
    expect(await undo(copied, { kind: 'list', id: copy })).toEqual(['saved']);
    expect(list(copy).list).toBeNull();
    expect(names(flats)).toEqual(['Porto flat']);
  });

  it('gives a field to every list without moving a value, and hides what is deleted', async () => {
    const { send, page, list } = lists();
    const [flats, people, rent, ana] = Array.from({ length: 4 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
    ];
    await send([
      new_list(flats, 'Flats', { fields: [field('Rent', { is: 'number' }, rent)] }),
      new_list(people, 'People'),
      new_page(ana, 'Ana', {
        in_lists: [...row(flats), ...row(people)],
        values: { [rent]: words('900') },
      }),
    ]);
    const column: NotebookChange = {
      writer: 'notebook',
      about: about('list', people, `column:${rent}`),
      saw: null,
      wants: END,
    };
    expect([...(await send([column])).values()][0]).toMatchObject({ is: 'refused' });
    const everywhere: NotebookChange = {
      writer: 'notebook',
      about: about('field', rent, 'list_id'),
      saw: flats,
      wants: null,
    };
    await send([everywhere, column]);
    expect(list(people).list!.columns).toMatchObject([{ field_id: rent }]);
    expect(page(ana)).toMatchObject({ facts: [rent], values: { [rent]: { value: words('900') } } });
    await send([
      { writer: 'notebook', about: about('field', rent, 'deleted'), saw: false, wants: true },
    ]);
    expect([list(people).list!.columns, list(flats).list!.columns]).toEqual([[], []]);
  });
});

describe('links', () => {
  async function shoots() {
    const all = lists();
    const [films, crew, who, dune, ana, leo] = Array.from({ length: 6 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    await all.send([
      new_list(crew, 'Crew'),
      new_list(films, 'Films', { fields: [field('Who', only(crew), who)] }),
      new_page(dune, 'Dunes', { in_lists: row(films) }),
      new_page(ana, 'Ana', { in_lists: row(crew) }),
      new_page(leo, 'Leo', { in_lists: row(crew) }),
    ]);
    const back = all.list(crew).fields.find(({ type }) => type.is === 'link_back')!;
    const linked = (page: string, id: string) => {
      const value = all.page(page).values[id]?.value;
      return value?.is === 'links' ? value.to.map((one) => one.id) : [];
    };
    return { ...all, films, crew, who, dune, ana, leo, back, linked };
  }

  it('stand once and show on both sides, and each person takes back only their own', async () => {
    const { send, undo, linked, page, list, names, ...ids } = await shoots();
    const { who, dune, ana, leo, back, crew, films } = ids;
    expect(back).toMatchObject({ name: 'Films', list_id: crew });
    const first = act();
    await send([set(dune, who, null, links(ana))], {}, first);
    // This window did not see the first link.
    await send([set(leo, back.id, null, links(dune))]);
    expect(linked(dune, who)).toEqual([ana, leo]);
    expect([linked(ana, back.id), linked(leo, back.id)]).toEqual([[dune], [dune]]);
    expect(await undo(first, { kind: 'page', id: ana })).toEqual(['saved']);
    expect(linked(dune, who)).toEqual([leo]);
    await send([
      { writer: 'notebook', about: about('list', films, 'name'), saw: 'Films', wants: 'Shoots' },
    ]);
    const shown = () => list(crew).fields.find(({ id }) => id === back.id);
    expect(shown()!.name).toBe('Shoots');
    // Out of its list, a page does not show on the other side, and then it comes back.
    const place = page(dune).in_lists[0];
    await send([in_list(dune, films, place, null)]);
    expect(linked(leo, back.id)).toEqual([]);
    await send([in_list(dune, films, null, END)]);
    const deleted = (saw: boolean): NotebookChange => ({
      writer: 'notebook',
      about: about('field', who, 'deleted'),
      saw,
      wants: !saw,
    });
    await send([deleted(false)]);
    expect(shown()).toBeUndefined();
    await send([deleted(true)]);
    expect(linked(leo, back.id)).toEqual([dune]);
    const sort = { field_id: back.id, down: false };
    expect(names(crew, { sort })).toEqual(['Leo', 'Ana']);
  });

  it('follow two pages that became one, and say which ones bring messages', async () => {
    const { send, things, database, linked, who, dune, ana, leo, back, answers } = await shoots();
    await send([set(dune, who, null, links(ana))]);
    const one = (id: string) => ({ kind: 'page', id });
    await things.change(act(), [becomes_one(0, one(ana), one(leo))]);
    expect([linked(dune, who), linked(leo, back.id)]).toEqual([[leo], [dune]]);
    const messages = (side: 'from' | 'to', id: string) =>
      database.read((sql) => notebook.message_links(sql, mira, side, [id]));
    const link = { from: dune, to: leo, field_id: who, brings_messages: null };
    expect([messages('from', dune), messages('to', leo)]).toEqual([[link], [link]]);
    expect(await answers([set(dune, who, links(leo), null)])).toEqual(['saved']);
    expect(linked(leo, back.id)).toEqual([]);
    const file = [{ kind: 'file', id: 'file_1', part: null }];
    expect(await answers([set(dune, who, null, { is: 'links', to: file })])).toEqual(['refused']);
  });

  it('come from names when a field starts to link, and one undo gives the words back', async () => {
    const { send, undo, linked, page, ana, dune, crew } = await shoots();
    await send([set(dune, city, null, words(' ana ')), set(ana, city, null, words('Porto'))]);
    const typed = act();
    await send(
      [
        {
          writer: 'notebook',
          about: about('field', city, 'type'),
          saw: { is: 'text' },
          wants: only(crew),
        },
      ],
      {},
      typed,
    );
    expect(linked(dune, city)).toEqual([ana]);
    expect(page(ana).values[city]!.means).toEqual({ is: 'does_not_fit', words: 'Porto' });
    expect(await undo(typed, { kind: 'field', id: city })).toEqual(['saved']);
    expect(await undo(typed, { kind: 'page', id: dune })).toEqual(['saved', 'saved']);
    expect(page(dune).values[city]!.value).toEqual(words(' ana '));
  });
});

describe('the rows of a list', () => {
  async function jobs() {
    const all = lists();
    const [list, fee, step, due, open, won] = Array.from({ length: 6 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const choice = (id: string, name: string) => ({ id, name, colour: 'sky', ends_here: false });
    await all.send([
      new_list(list, 'Jobs', {
        fields: [
          field('Fee', { is: 'money', currency: 'EUR' }, fee),
          {
            ...field('Step', { is: 'choice' }, step),
            choices: [choice(open, 'Open'), choice(won, 'Won')],
          },
          field('Due', { is: 'date', every_year: false, remind_on_the_day: false }, due),
        ],
      }),
    ]);
    const job = (name: string, values: Record<string, string>) =>
      new_page(randomUUID(), name, {
        in_lists: row(list),
        values: Object.fromEntries(Object.entries(values).map(([id, one]) => [id, words(one)])),
      });
    await all.send([
      job('Reel', {
        [fee]: '€1,200',
        [step]: 'won',
        [due]: '2027-02-03',
        [birthday]: '1990-12-30',
      }),
      job('Poster', { [fee]: '$300', [step]: 'Open', [due]: 'soon' }),
      job('Áudio', { [fee]: '0.10', [step]: 'open', [due]: '2027-01-20', [city]: 'Köln' }),
      job('Site', { [birthday]: '1988-02-29' }),
      job('Book', { [fee]: '0.20', [step]: 'maybe' }),
    ]);
    return { ...all, list, fee, step, due, open, won };
  }

  it('pass the filters and stand in order, with what does not fit and what is empty last', async () => {
    const { names, ask, list, fee, step, due, open } = await jobs();
    const by = (field_id: string, down = false) => names(list, { sort: { field_id, down } });
    expect(by(fee)).toEqual(['Áudio', 'Book', 'Reel', 'Poster', 'Site']);
    expect(by(fee, true)).toEqual(['Reel', 'Book', 'Áudio', 'Poster', 'Site']);
    expect(by(step)).toEqual(['Poster', 'Áudio', 'Reel', 'Book', 'Site']);
    expect(by(NAME_OF_PAGE)).toEqual(['Áudio', 'Book', 'Poster', 'Reel', 'Site']);
    const filter = (field_id: string, test: any, or_empty = false) => ({
      filters: [{ field_id, test, or_empty }],
    });
    const days = { is: 'days', from: null, to: '2027-01-31' };
    expect(names(list, filter(due, days))).toEqual(['Áudio']);
    expect(names(list, filter(due, days, true))).toEqual(['Áudio', 'Site', 'Book']);
    expect(names(list, filter(city, { is: 'has_words', words: 'KOLN' }))).toEqual(['Áudio']);
    // A filter that does not fit the type of its field does not count.
    expect(names(list, filter(city, days))).toHaveLength(5);
    const answer = ask(list, {
      ...filter(step, { is: 'one_of', choice_ids: [open] }),
      window: { is: 'table', from: 1, count: 1 },
    });
    expect(answer).toMatchObject({ total: 2, left_out: 3, sums: { [fee]: 0.1 } });
    expect(answer.rows).toMatchObject({ rows: [{ name: 'Áudio' }] });
    const around = { is: 'days', from: '2026-12-01', to: '2027-01-31' };
    expect(names(list, filter(birthday, around))).toEqual(['Reel']);
  });

  it('stand on a board and in a calendar, each with its own total', async () => {
    const { ask, list, fee, step, due, open, won } = await jobs();
    const board = ask(list, { window: { is: 'board', by: step, count: 1, columns: [] } }).rows;
    expect(board).toMatchObject({
      columns: [
        { choice_id: null, total: 2, rows: [{ name: 'Site' }] },
        { choice_id: open, total: 2, sums: { [fee]: 0.1 }, rows: [{ name: 'Poster' }] },
        { choice_id: won, total: 1, sums: { [fee]: 1200 } },
      ],
    });
    const month = (by: string, from: string, to: string) =>
      ask(list, { window: { is: 'calendar', by, from, to, count: 5 } }).rows;
    expect(month(due, '2027-01-01', '2027-01-31')).toMatchObject({
      days: [{ day: '2027-01-20', rows: [{ name: 'Áudio' }] }],
      no_day: { total: 3 },
      before: null,
      after: { name: 'Reel', day: '2027-02-03' },
    });
    expect(month(birthday, '2026-12-28', '2027-02-28')).toMatchObject({
      days: [{ day: '2026-12-30' }, { day: '2027-02-28', rows: [{ name: 'Site' }] }],
      before: { name: 'Site', day: '2026-02-28' },
      after: { name: 'Reel', day: '2027-12-30' },
    });
  });

  it('give a label a list of its own, with its facts as columns', async () => {
    const { send, database, list } = lists();
    await send([
      new_page(randomUUID(), 'Ana', {
        label_id: FIRST_LABELS.person,
        values: { [mail]: words('ana@example.com') },
      }),
    ]);
    const of = { kind: 'label', id: FIRST_LABELS.person } as const;
    const { columns } = list(of.id, 'label').list!;
    expect(columns.map(({ field_id }) => field_id)).toContain(mail);
    const question = {
      of,
      filters: [],
      sort: null,
      window: { is: 'table', from: 0, count: 9 },
      time_zone: 'Europe/London',
    } as const;
    expect(database.read((sql) => read(sql, 'table', question))).toBe(
      'Name,Email,Phone,City,Birthday\nAna,ana@example.com,,,',
    );
  });
});

describe('views', () => {
  it('change one setting at a time, so two people do not stop each other', async () => {
    const { send, answers, list } = lists();
    const [flats, board] = [randomUUID(), randomUUID()];
    const settings: ViewSettings = {
      name: 'Board',
      shows: 'board',
      by: city,
      sort: null,
      filters: [],
      widths: {},
    };
    const change = (name: any, saw: any, wants: any): NotebookChange => ({
      writer: 'notebook',
      about: about('view', board, name) as never,
      saw,
      wants,
    });
    await send([
      new_list(flats, 'Flats'),
      change(null, null, { ...settings, of: { kind: 'list', id: flats }, place: END }),
    ]);
    const sort = { field_id: city, down: true };
    expect(
      await answers([
        change(`width:${city}`, null, 240),
        change('sort', null, sort),
        change('name', 'Old', 'New'),
      ]),
    ).toEqual(['saved', 'saved', 'changed_since']);
    const { of, order, id: _id, ...now } = list(flats).views[1]!;
    expect(now).toEqual({ ...settings, sort, widths: { [city]: 240 } });
    await send([change(null, { ...now, of, place: { order } }, null)]);
    expect(list(flats).views.map(({ name }) => name)).toEqual(['Table']);
  });
});

describe('a table from elsewhere', () => {
  it('comes in once, takes the pages that exist and fills only what is empty', async () => {
    const { send, database, things, page, list, names, ask } = lists();
    const [flats, ana] = [randomUUID(), randomUUID()];
    await send([
      new_list(flats, 'People'),
      new_page(ana, 'Ana Ruiz', { values: { [city]: words('Porto') } }),
    ]);
    const app = Fastify();
    const identity = () => ({ who: mira, for_whom: null });
    await app.register(routes, {
      prefix: '/api',
      database,
      things,
      identity,
    } as unknown as AreaServices);
    const text = [
      'Name;City;Fee;Step;Contact',
      'ana ruiz;Oslo;$1,200;Won;ana@example.com',
      '"Leo ""L"" Park";"Bonn; Beuel";$300;Open;leo@example.com',
      'Kim;;$20;won;kim@example.com',
      'Ada;;$5;Open;ada@example.com',
    ].join('\r\n');
    const payload = { act_id: randomUUID(), list_id: flats, text, has_names: true };
    const bring = async () =>
      (await app.inject({ method: 'POST', url: BRING_IN_PATH, payload })).json();
    const first = await bring();
    expect(await bring()).toEqual(first);
    expect(first.page_ids).toHaveLength(4);
    expect(names(flats)).toEqual(['Ana Ruiz', 'Leo "L" Park', 'Kim', 'Ada']);
    expect(page(ana).values[city]!.value).toEqual(words('Porto'));
    const { fields, list: shown } = list(flats);
    const columns = shown!.columns.map(({ field_id }) => fields.find(({ id }) => id === field_id)!);
    expect(columns.map(({ name, type, choices }) => [name, type.is, choices.length])).toEqual([
      ['City', 'text', 0],
      ['Fee', 'money', 0],
      ['Step', 'choice', 2],
      ['Contact', 'mail', 0],
    ]);
    expect(ask(flats).sums).toEqual({ [columns[1]!.id]: 1525 });
    await app.close();
  });
});
