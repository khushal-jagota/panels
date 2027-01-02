import { describe, expect, it } from 'vitest';
import { create, fixture, now } from '../tests/ticket_fixture.ts';
import type { Clock } from '../core/clock.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import { ticket_kind } from '../tickets/thing_kind.ts';
import {
  becomes_one,
  Things,
  type Act,
  type Change,
  type Kind,
  type Line,
  type Person,
  type Stopped,
  type Viewer,
  type Writer,
  type WrittenThing,
} from './index.ts';

const mira: Person = { kind: 'person', id: 'person_mira' };
const act = (id: string, more: Partial<Act> = {}): Act => ({
  id,
  by: { who: mira, for_whom: null },
  ...more,
});

/** An invented kind whose things are rows in memory, so a rollback leaves them as they are. */
class Shelf {
  readonly rows = new Map<string, string>();
  #serial = 0;
  readonly name: string;
  readonly hidden = new Set<string>();
  constructor(name: string) {
    this.name = name;
  }
  readonly kind: Kind = {
    name: 'Example',
    describe: (_sql, _viewer, ids) =>
      new Map(
        ids.map((id) => {
          const name = this.rows.get(id);
          return [id, name === undefined ? { is: 'gone' } : { is: 'there', name, line: this.name }];
        }),
      ),
    can_see: (_sql, _viewer, ids) => new Set(ids.filter((id) => !this.hidden.has(id))),
  };
  #stopped({ about, saw, wants, words }: Change<string>): Stopped<string> | null {
    const { id } = about[0]!;
    const now = id === null ? null : (this.rows.get(id) ?? null);
    if (saw === null && now !== null) return { is: 'refused', why: 'This id exists.' };
    if (now !== saw) return { is: 'changed_since', now };
    if (wants === 'refuse me') return { is: 'refused', why: 'Not this word.' };
    if (wants === 'which?' && !words)
      return { is: 'choose', question: 'Which calendar?', choices: [] };
    return null;
  }
  readonly writer: Writer<string> = {
    check: async (_by, changes) =>
      changes.map((change) => this.#stopped(change) ?? { is: 'clear' as const }),
    write: (_tx, _act, changes) => {
      const stopped = new Map<number, Stopped<string>>();
      const lines: Line<string>[] = [];
      const things: WrittenThing[] = [];
      for (const change of changes) {
        const no = this.#stopped(change);
        if (no) {
          stopped.set(change.number, no);
          continue;
        }
        const { number, saw, wants } = change;
        const { kind, part, field, id } = change.about[0]!;
        const made = id ?? `${this.name}-${++this.#serial}`;
        if (wants === null) this.rows.delete(made);
        else this.rows.set(made, wants);
        lines.push({
          change: number,
          what: saw === null ? 'made' : wants === null ? 'deleted' : 'changed',
          about: [{ kind, id: made, part, field }],
          before: saw,
          after: wants,
        });
        const outside_id = change.words?.outside_id;
        things.push({ kind, id: made, ...(outside_id === undefined ? {} : { outside_id }) });
      }
      return { stopped, lines, things };
    },
    outside: { no: 'It is only here.' },
  };
}
function home() {
  const database = fixture();
  const events = new Shelf('event');
  const pears = new Shelf('pear');
  const clock = { nowUnix: () => now } as Clock;
  const writers = { events: events.writer, pears: pears.writer } as Record<string, Writer>;
  const kinds = { ticket: ticket_kind, event: events.kind, pear: pears.kind };
  const things = new Things(database, clock, { kinds, writers });
  return { database, events, pears, things };
}
const change = (
  number: number,
  kind: 'event' | 'pear',
  id: string | null,
  saw: string | null,
  wants: string | null,
  more: Partial<Change> = {},
): Change => ({
  number,
  writer: `${kind}s`,
  about: [{ kind, id, part: null, field: null }],
  saw,
  wants,
  ...more,
});
const lines = (
  database: Database,
  things: Things,
  kind: string,
  id: string,
  viewer: Viewer = mira,
) => database.read((sql) => things.history(sql, viewer, { kind, id }, { limit: 10 }));

describe('the one way in', () => {
  it('saves changes of several parts as one act, and describes them beside a Ticket', async () => {
    const { database, things, events } = home();
    const ticket = create(database);
    const answers = await things.change(act('a'), [
      change(0, 'event', null, null, 'Lunch'),
      change(1, 'pear', null, null, 'Green'),
    ]);
    expect([...answers]).toEqual([
      [0, { is: 'saved', things: [{ kind: 'event', id: 'event-1' }] }],
      [1, { is: 'saved', things: [{ kind: 'pear', id: 'pear-1' }] }],
    ]);
    expect(lines(database, things, 'event', 'event-1')).toMatchObject([
      { act: 'a', by: { who: mira }, what: 'made', before: null, after: 'Lunch', at: now },
    ]);
    events.rows.set('event-2', 'Private');
    events.hidden.add('event-2');
    const all = [
      { kind: 'ticket', id: ticket.id },
      { kind: 'event', id: 'event-2' },
      { kind: 'event', id: 'event-1' },
      { kind: 'ticket', id: 't_nowhere' },
    ];
    expect(database.read((sql) => things.describe(sql, mira, all))).toEqual([
      { thing: all[0], is: 'there', name: 'Test ticket', line: expect.any(String) },
      { thing: all[1], is: 'gone' },
      { thing: all[2], is: 'there', name: 'Lunch', line: 'event' },
      { thing: all[3], is: 'gone' },
    ]);
  });

  it('gives a call that comes twice its first answer, and lets a later call join the act', async () => {
    const { database, things, pears } = home();
    // The screen made this id itself.
    const first = [change(0, 'pear', 'pear-of-a-screen', null, 'Green')];
    const answer = await things.change(act('a'), first);
    expect(answer.get(0)!.is).toBe('saved');
    expect(await things.change(act('a'), first)).toEqual(answer);
    const both = await Promise.all([
      things.change(act('b'), [change(0, 'pear', null, null, 'Red')]),
      things.change(act('b'), [change(0, 'pear', null, null, 'Red')]),
    ]);
    expect(both[0]).toEqual(both[1]);
    expect(pears.rows.size).toBe(2);
    expect(
      (await things.change(act('c'), [change(0, 'pear', 'pear-of-a-screen', null, 'Blue')])).get(0),
    ).toEqual({ is: 'refused', why: 'This id exists.' });

    await things.change(act('a'), [change(1, 'pear', 'pear-of-a-screen', 'Green', 'Ripe')]);
    expect(lines(database, things, 'pear', 'pear-of-a-screen')).toMatchObject([
      { act: 'a', what: 'made', before: null, after: 'Ripe' },
    ]);
    const other: Act = act('a', { by: { who: { ...mira, id: 'person_ola' }, for_whom: null } });
    await expect(things.change(other, [change(2, 'pear', null, null, 'Blue')])).rejects.toThrow(
      'another author',
    );
  });

  it('makes one line only of changes to the same part and field', async () => {
    const { database, things } = home();
    await things.change(act('a'), [change(0, 'event', 'series', null, 'A')]);
    for (const [number, part, field, saw, wants] of [
      [0, '2027-03-01', 'start', 'A', 'B'],
      [1, '2027-03-01', 'start', 'B', 'C'],
      [2, '2027-03-08', 'start', 'C', 'D'],
      [3, '2027-03-08', 'a name that nobody knows', 'D', 'E'],
      [4, null, 'start', 'E', 'F'],
    ] as const) {
      const about = [{ kind: 'event', id: 'series', part, field }];
      await things.change(act('b'), [change(number, 'event', null, saw, wants, { about })]);
    }
    expect(
      lines(database, things, 'event', 'series').map(({ about, before, after }) => [
        about[0]!.part,
        about[0]!.field,
        before,
        after,
      ]),
    ).toEqual([
      [null, 'start', 'E', 'F'],
      ['2027-03-08', 'a name that nobody knows', 'D', 'E'],
      ['2027-03-08', 'start', 'C', 'D'],
      ['2027-03-01', 'start', 'A', 'C'],
      [null, null, null, 'A'],
    ]);
  });
});

describe('a change that stops', () => {
  it('stops the call if it has a question or is refused, and stops alone if the value is newer', async () => {
    const { things, pears } = home();
    pears.rows.set('p', 'Blue');
    const good = change(0, 'event', null, null, 'Lunch');
    for (const word of ['which?', 'refuse me']) {
      const answers = await things.change(act(word), [good, change(1, 'pear', null, null, word)]);
      expect([...answers.values()].map(({ is }) => is)).toEqual([
        'refused',
        word === 'which?' ? 'choose' : 'refused',
      ]);
    }
    const answers = await things.change(act('a'), [good, change(1, 'pear', 'p', 'Green', 'Red')]);
    expect([...answers.values()]).toEqual([
      { is: 'saved', things: [{ kind: 'event', id: 'event-1' }] },
      { is: 'changed_since', now: 'Blue' },
    ]);
    expect(pears.rows.get('p')).toBe('Blue');
  });

  it('refuses a writer that stops half of a group', async () => {
    const { things, pears, events } = home();
    pears.rows.set('p', 'Blue');
    await expect(
      things.change(act('a'), [
        change(0, 'pear', null, null, 'Red', { together: 'pair' }),
        change(1, 'pear', 'p', 'Green', 'Red', { together: 'pair' }),
      ]),
    ).rejects.toThrow('only a part of the group');
    expect([pears.rows.size, events.rows.size]).toEqual([1, 0]);
  });

  it('keeps the name of a group on each line, also of two merges', async () => {
    const { database, things } = home();
    const pears = ['a', 'b', 'c'].map((id) => ({ kind: 'pear', id }));
    await things.change(act('a'), [
      { ...becomes_one(0, pears[0]!, pears[2]!), together: 'pair' },
      { ...becomes_one(1, pears[1]!, pears[2]!), together: 'pair' },
      change(2, 'pear', 'd', null, 'Green', { together: 'other' }),
    ]);
    expect(lines(database, things, 'pear', 'c')).toMatchObject([
      { about: [{ id: 'b' }, { id: 'c' }], together: 'pair' },
      { about: [{ id: 'a' }, { id: 'c' }], together: 'pair' },
    ]);
    expect(lines(database, things, 'pear', 'd')).toMatchObject([{ together: 'other' }]);
  });

  it('lets the caller of an open write take back the changes of two writers', () => {
    const { database, things } = home();
    const write = (tx: TransactionSql) => {
      expect(things.apply(tx, act('a'), [change(0, 'event', null, null, 'Lunch')]).get(0)!.is).toBe(
        'saved',
      );
      const second = things.apply(tx, act('a'), [change(1, 'pear', null, null, 'refuse me')]);
      if (second.get(1)!.is !== 'saved') throw new Error('both or none');
    };
    expect(() => database.write(write)).toThrow('both or none');
    expect(lines(database, things, 'event', 'event-1')).toEqual([]);
    expect(database.read((sql) => sql.get('SELECT COUNT(*) AS count FROM thing_answers'))).toEqual({
      count: 0,
    });
  });
});

describe('ids', () => {
  it('follows a thing that became one with another, also for outside ids and deleted words', async () => {
    const { database, things } = home();
    await things.change(act('a'), [
      change(0, 'pear', null, null, 'Old', { words: { outside_id: 'shop/1' } }),
      change(1, 'pear', null, null, 'Middle'),
      change(2, 'pear', null, null, 'New'),
    ]);
    const [old, middle, last] = [1, 2, 3].map((n) => ({ kind: 'pear', id: `pear-${n}` }));
    const merged = await things.change(act('b'), [
      becomes_one(0, old, middle),
      becomes_one(1, middle, last),
    ]);
    expect([...merged.values()].map(({ is }) => is)).toEqual(['saved', 'saved']);
    expect((await things.change(act('c'), [becomes_one(0, last, old)])).get(0)!.is).toBe('refused');
    database.read((sql) => {
      expect(things.describe(sql, mira, [old])).toMatchObject([{ thing: last, name: 'New' }]);
      expect(things.known(sql, 'pear', ['shop/1', 'shop/2'])).toEqual(
        new Map([['shop/1', last.id]]),
      );
      expect(sql.all('SELECT thing_id,leads_to FROM thing_state ORDER BY thing_id')).toEqual([
        { thing_id: old.id, leads_to: last.id },
        { thing_id: middle.id, leads_to: last.id },
      ]);
    });
    database.write((tx) => things.forget(tx, [last]));
    const history = lines(database, things, 'pear', old.id);
    expect(history).toHaveLength(5);
    for (const line of history)
      expect(line).toMatchObject({ by: { who: mira }, before: null, after: null });
  });
});
