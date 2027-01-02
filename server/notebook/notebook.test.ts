import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { AreaServices } from '../core/authority/register.ts';
import { is_body_read } from '../core/http/body_reads.ts';
import { notebook_parts } from '../notebook_parts.ts';
import {
  FIRST_FACTS,
  FIRST_LABELS,
  notebook_request,
  type NotebookChange,
} from '../shared/notebook.ts';
import { becomes_one } from '../things/index.ts';
import { notebook, page_answers } from './index.ts';
import { routes } from './routes.ts';
import { about, act, home, mira, new_page, read, set, words } from './testing/home.ts';

const { mail, phone, birthday, city } = FIRST_FACTS;

describe('pages in the tree', () => {
  it('makes, moves and reads them, and puts no page into itself', async () => {
    const { send, answers, page, tree } = home();
    const [plan, shoot, cut] = [randomUUID(), randomUUID(), randomUUID()];
    await send([
      new_page(plan, 'Plan'),
      new_page(shoot, 'Shoot', { place: { before: plan, parent_id: null } }),
      new_page(cut, 'Cut', { place: { before: null, parent_id: plan } }),
    ]);
    expect(tree().map(({ name, has_pages_inside }) => [name, has_pages_inside])).toEqual([
      ['Shoot', false],
      ['Plan', true],
    ]);
    const was = { order: page(plan).order, parent_id: null };
    const move = (parent_id: string): NotebookChange => ({
      writer: 'notebook',
      about: about('page', plan, 'place'),
      saw: was,
      wants: { before: null, parent_id },
    });
    expect(await answers([move(cut)])).toEqual(['refused']);
    expect(await answers([move(shoot)])).toEqual(['saved']);
    expect(page(cut).inside.map(({ name }) => name)).toEqual(['Shoot', 'Plan']);
    expect(tree([], cut).map(({ name }) => name)).toEqual(
      expect.arrayContaining(['Shoot', 'Plan', 'Cut']),
    );
    expect(await answers([new_page(cut, 'Again')])).toEqual(['refused']);
    expect(await answers([new_page('cut-1', 'Not random')])).toEqual(['refused']);
  });

  it('takes a made page back only if nothing of others stands in it', async () => {
    const { send, undo, page, database } = home();
    const [plan, note] = [randomUUID(), randomUUID()];
    const made = act();
    await send([new_page(plan, 'Plan', { values: { [city]: words('Porto') } })], {}, made);
    await send([new_page(note, 'Note', { place: { before: null, parent_id: plan } })]);
    expect(await undo(made, { kind: 'page', id: plan })).toEqual(['stays']);
    database.write((tx) => page_answers(notebook_parts).forget(tx, [note]));
    expect(await undo(made, { kind: 'page', id: plan })).toEqual(['saved']);
    expect(page(plan)).toBeNull();
  });

  it('keeps each page in the tree after the top one becomes one with a page deep inside it', async () => {
    const { send, things, page, tree, database } = home();
    const [top, middle, deep] = [randomUUID(), randomUUID(), randomUUID()];
    const inside = (parent_id: string) => ({ place: { before: null, parent_id } });
    await send([
      new_page(top, 'Top'),
      new_page(middle, 'Middle', inside(top)),
      new_page(deep, 'Deep', { ...inside(middle), label_id: FIRST_LABELS.person }),
    ]);
    const one = (id: string) => ({ kind: 'page', id });
    await things.change(act(), [becomes_one(0, one(top), one(deep))]);
    const names = (open: string[]) =>
      tree(open).map(({ name, parent_id, has_pages_inside }) => [
        name,
        parent_id,
        has_pages_inside,
      ]);
    expect(names([])).toEqual([['Deep', null, true]]);
    expect(names([deep, middle]).sort()).toEqual([
      ['Deep', null, true],
      ['Middle', deep, false],
    ]);
    expect([page(deep).inside, page(middle).inside]).toEqual([[], [{ id: deep, name: 'Deep' }]]);
    // To delete the inner page does not take along the one that holds it.
    expect(database.read((sql) => page_answers(notebook_parts).goes_with(sql, [middle]))).toEqual(
      [],
    );
  });

  it('follows two pages that became one, and survives a parent that becomes its own child', async () => {
    const { send, things, page, tree, database } = home();
    const [old, stays, inside] = [randomUUID(), randomUUID(), randomUUID()];
    await send([
      new_page(old, 'Ana R.', { values: { [mail]: words('ana@example.com') } }),
      new_page(stays, 'Ana Ruiz', { place: { before: null, parent_id: old } }),
      new_page(inside, 'Notes', { place: { before: null, parent_id: old } }),
    ]);
    const one = (id: string) => ({ kind: 'page', id });
    await things.change(act(), [becomes_one(0, one(old), one(stays))]);
    expect(page(old).id).toBe(stays);
    expect(tree().map(({ name, has_pages_inside }) => [name, has_pages_inside])).toEqual([
      ['Ana Ruiz', true],
    ]);
    expect(tree([old]).map(({ name }) => name)).toContain('Notes');
    expect(database.read((sql) => notebook.pages_with(sql, mira, 'Ana <ANA@example.com>'))).toEqual(
      [{ page_id: stays, field_id: mail, in_bin: false }],
    );
  });
});

describe('facts and labels', () => {
  it('starts a page with the facts of its label, and brings the label back to its pages', async () => {
    const { send, undo, page, tree, database, things } = home();
    const [ana, leo] = [randomUUID(), randomUUID()];
    await send([
      new_page(ana, 'Ana Ruiz', {
        label_id: FIRST_LABELS.person,
        values: { [birthday]: words('next May'), [city]: words('Porto') },
      }),
      new_page(leo, 'Leo', { label_id: FIRST_LABELS.person }),
    ]);
    expect(page(ana)).toMatchObject({
      label_id: FIRST_LABELS.person,
      made_at: '2027-01-12T10:00:00Z',
      facts: [mail, phone, city, birthday],
      values: { [birthday]: { means: { is: 'does_not_fit', words: 'next May' } } },
    });
    const thing = { kind: 'page', id: ana };
    expect(database.read((sql) => things.describe(sql, mira, [thing]))).toEqual([
      { thing, is: 'there', name: 'Ana Ruiz', line: 'Person' },
    ]);
    const { id: _id, ...person } = database
      .read((sql) => read(sql, 'overview', null))
      .labels.map(({ columns: _columns, ...label }: any) => label)[0];
    const deleted = act();
    const whole = about('label', FIRST_LABELS.person, null);
    await send([{ writer: 'notebook', about: whole, saw: person, wants: null }], {}, deleted);
    expect(page(ana)).toMatchObject({ label_id: null, facts: [city, birthday] });
    expect(tree().map(({ name }) => name)).toEqual(['Ana Ruiz', 'Leo']);
    const label: NotebookChange = {
      writer: 'notebook',
      about: about('page', leo, 'label'),
      saw: null,
      wants: FIRST_LABELS.company,
    };
    await send([label]);
    expect(await undo(deleted, { kind: 'label', id: FIRST_LABELS.person })).toEqual(['saved']);
    expect([page(ana).label_id, page(leo).label_id]).toEqual([
      FIRST_LABELS.person,
      FIRST_LABELS.company,
    ]);
    // Both stand in the list of their label.
    expect(tree()).toEqual([]);
  });

  it('finds each page with an address, also after the field gets its type', async () => {
    const { send, database } = home();
    const [ana, firm, note] = [randomUUID(), randomUUID(), randomUUID()];
    await send([
      new_page(ana, 'Ana', { values: { [phone]: words('+49 (30) 901820') } }),
      new_page(firm, 'Northlight', { values: { [mail]: words(' @Northlight.example') } }),
      new_page(note, 'Note', { values: { [city]: words('leo@example.com') } }),
    ]);
    const found = (address: string) =>
      database.read((sql) => notebook.pages_with(sql, mira, address).map((one) => one.page_id));
    expect(found('0049 30 901820')).toEqual([ana]);
    expect(found('@northlight.example')).toEqual([firm]);
    expect(found('901820')).toEqual([]);
    expect(found('leo@example.com')).toEqual([]);
    await send([
      {
        writer: 'notebook',
        about: about('field', city, 'type'),
        saw: { is: 'text' },
        wants: { is: 'mail' },
      },
    ]);
    expect(found('LEO@example.com')).toEqual([note]);
  });

  it('makes choices from the words, keeps the values, and knows when a page reached one', async () => {
    const { send, undo, page, time, database } = home();
    const [ana, leo, won] = [randomUUID(), randomUUID(), randomUUID()];
    await send([
      new_page(ana, 'Ana', { values: { [city]: words('Open') } }),
      new_page(leo, 'Leo', { values: { [city]: words('open ') } }),
    ]);
    const typed = act();
    const type = { writer: 'notebook', about: about('field', city, 'type') } as const;
    await send([{ ...type, saw: { is: 'text' }, wants: { is: 'choice' } }], {}, typed);
    const field = () =>
      database.read((sql) => read(sql, 'pages', { page_ids: [ana, leo] }).fields[0]);
    const [open] = field().choices;
    expect(field().choices).toMatchObject([{ name: 'Open', ends_here: false }]);
    const choice = (id: string) => about('field', city, `choice:${id}`);
    const { order: _order, id: _id, ...as_made } = open;
    const ends = { name: 'Won', colour: 'green', ends_here: true };
    await send([
      {
        writer: 'notebook',
        about: choice(open.id),
        saw: as_made,
        wants: { ...as_made, name: 'In work' },
      },
      { writer: 'notebook', about: choice(won), saw: null, wants: ends },
    ]);
    // The value is still the word, and it follows its choice to the new name.
    expect(page(leo).values[city]).toMatchObject({
      means: { is: 'choice', choice_id: open.id },
      value: words('open '),
    });
    time.now += 86_400;
    const reached = act();
    await send([set(ana, city, words('Open'), words('won'))], {}, reached);
    expect(page(ana).values[city]).toMatchObject({
      value: { is: 'choice', choice_id: won },
      since: '2027-01-13T10:00:00Z',
      reached: { [won]: '2027-01-13T10:00:00Z' },
    });
    expect(await undo(reached, { kind: 'page', id: ana })).toEqual(['saved']);
    expect(page(ana).values[city]!.reached).not.toHaveProperty(won);
    await send([{ ...type, saw: { is: 'choice' }, wants: { is: 'text' } }]);
    expect(page(leo).values[city]!.means).toEqual({ is: 'text', text: 'open ' });
  });
});

describe('changes that stop', () => {
  it('leaves newer values, goes on with the others, and holds a group together', async () => {
    const { send, answers, page } = home();
    const ana = randomUUID();
    await send([new_page(ana, 'Ana', { values: { [city]: words('Porto') } })]);
    const late = set(ana, city, words('Lisbon'), words('Berlin'));
    const fresh = set(ana, mail, null, words('ana@example.com'));
    expect(await answers([fresh, late], { together: 'row' })).toEqual(['stays', 'changed_since']);
    expect(page(ana).values[mail]).toBeUndefined();
    expect(await answers([fresh, late])).toEqual(['saved', 'changed_since']);
    expect(await answers([set(randomUUID(), city, null, words('Oslo'))])).toEqual([
      'changed_since',
    ]);
    const back = { way_back: { is: 'restore' } } as const;
    const address = set(ana, mail, words('ana@example.com'), null);
    expect(await answers([address, set(ana, city, words('Porto'), null)], back)).toEqual([
      'stays',
      'saved',
    ]);
  });
});

describe('what Things will ask of a page', () => {
  it('gives the words for an agent, for the search and for the bin', async () => {
    const { send, database } = home();
    const [ana, note] = [randomUUID(), randomUUID()];
    await send([
      new_page(ana, 'Ana', {
        label_id: FIRST_LABELS.person,
        values: { [phone]: words('030 901820'), [city]: words('Porto') },
      }),
      new_page(note, 'Note', { place: { before: null, parent_id: ana } }),
    ]);
    database.read((sql) => {
      expect(page_answers(notebook_parts).read(sql, mira, [ana]).get(ana)).toBe(
        '# Ana\nLabel: Person\nPhone: 030 901820\nCity: Porto',
      );
      expect(page_answers(notebook_parts).words(sql, [ana]).get(ana)).toEqual({
        name: 'Ana',
        other_names: ['030 901820'],
        digits: ['30901820'],
        text: ['Porto'],
      });
      expect(page_answers(notebook_parts).goes_with(sql, [ana])).toEqual([
        { kind: 'page', id: note },
      ]);
    });
    database.write((tx) => page_answers(notebook_parts).forget(tx, [ana, note]));
    expect(database.read((sql) => notebook.read(sql, mira, [ana, note]))).toEqual([null, null]);
  });
});

describe('a window', () => {
  it('gets the same answer to a short question and to a long one in the body', async () => {
    const { send, database } = home();
    const ana = randomUUID();
    await send([new_page(ana, 'Ana')]);
    const app = Fastify();
    const identity = () => ({ who: mira, for_whom: null });
    await app.register(routes, { prefix: '/api', database, identity } as unknown as AreaServices);
    const ask = async (page_ids: string[]) => {
      const { path, options } = notebook_request('pages', { page_ids });
      const { method = 'GET', body } = options;
      if (method === 'POST') expect(is_body_read(method, path)).toBe(true);
      const answer = await app.inject({ method, url: path, payload: body as object });
      if (answer.statusCode !== 200) throw new Error(answer.body);
      return { method, name: answer.json().pages[0].name };
    };
    expect(await ask([ana])).toEqual({ method: 'GET', name: 'Ana' });
    expect(await ask([ana, ...Array.from({ length: 60 }, () => randomUUID())])).toEqual({
      method: 'POST',
      name: 'Ana',
    });
    await app.close();
  });
});
