import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, onTestFinished } from 'vitest';
import { createDatabaseFromSeed } from '../../core/database/index.ts';
import { application_schema_seed } from '../../core/database/admission.ts';
import type { Act, Change } from '../../things/index.ts';
import { pages_for_message } from '../placing/index.ts';
import { tie_change, tie_writer, ties_of, tie_kinds, type Tie, type TieKind } from './index.ts';

const viewer = { kind: 'person', id: 'lee' } as const;
const act: Act = { id: 'add-person', by: { who: viewer, for_whom: null } };
const job: Tie = {
  id: 'first',
  from: 'jay',
  to: 'mill',
  kind: 'works_at',
  end: '2027-01-03',
  note: 'decides',
};
function home() {
  const root = mkdtempSync(join(tmpdir(), 'people-ties-'));
  const db = createDatabaseFromSeed(join(root, 'home.db'), application_schema_seed, () => {});
  onTestFinished(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const writer = tie_writer(db);
  return {
    write: (by: Act, ...changes: Change<Tie | TieKind>[]) =>
      db.write((tx) => writer.write(tx, by, changes)),
    read: (page: string) => db.read((sql) => ties_of(sql, viewer, page)),
    kinds: () => db.read((sql) => tie_kinds(sql, viewer)),
    writer,
  };
}

test('two periods in one act keep both page histories distinct and pass full days to Placing', () => {
  const { write, read } = home();
  const back = { ...job, id: 'second', start: '2027-01-05', end: '2027-01-05' };
  const custom: Tie = {
    id: 'rent',
    from: 'jay',
    to: 'hall',
    kind: 'lease',
  };
  write(
    { ...act, id: 'kinds' },
    tie_change(0, null, {
      id: 'lease',
      forward: 'Works at',
      reverse: 'Tenants',
      carries_messages: false,
    }),
    tie_change(1, null, {
      id: 'membership',
      forward: 'Member',
      reverse: 'Members',
      carries_messages: true,
    }),
  );
  const ties: Tie[] = [
    job,
    back,
    custom,
    { ...job, id: 'deal', kind: 'deal', to: 'offer' },
    { ...job, id: 'family', kind: 'sister', to: 'sue' },
    {
      ...custom,
      id: 'other',
      to: 'club',
      kind: 'membership',
    },
  ];
  const result = write(act, ...ties.map((value, i) => tie_change(i + 1, null, value)));
  expect(result.lines.slice(0, 2).map((l) => l.about)).toEqual(
    ['first', 'second'].map((field) => ['jay', 'mill'].map((id) => ({ kind: 'page', id, field }))),
  );
  expect(read('mill').map((r) => r.tie)).toEqual([job, back]);
  expect(read('hall')[0].label).toBe('Tenants');
  const records = read('jay');
  expect(records.find((r) => r.tie.id === 'rent')?.label).toBe('Works at');
  const pages = (day: string) =>
    pages_for_message(
      { at: Date.parse(day), from: { address: 'jay@example.test' }, to: [] },
      {
        own: [],
        time_zone: 'UTC',
        pages: [{ id: 'jay', addresses: ['jay@example.test'] }],
        same_address: (a, b) => a === b,
        ties: records.map((r) => r.placement),
        deals: [{ page: 'offer', opened: '2027-01-01', list: 'sales' }],
      },
    ).pages.sort();
  expect(pages('2027-01-03')).toEqual(['club', 'jay', 'mill', 'offer']);
  expect(pages('2027-01-04')).toEqual(['club', 'jay']);
  expect(pages('2027-01-05')).toEqual(['club', 'jay', 'mill']);
  expect(pages('2027-01-06')).toEqual(['club', 'jay']);
});

test('a later edit between check and Undo stops the entire group and Restore keeps jobs', async () => {
  const { write, read, writer } = home();
  const family: Tie = { id: 'family', kind: 'sister', from: 'jay', to: 'sue' };
  const made = write(act, tie_change(1, null, job), tie_change(2, null, family));
  const undo = made.lines.map((line, i): Change<Tie | TieKind> => ({
    ...tie_change(i, line.after, line.before),
    together: 'pair',
    way_back: { is: 'undo', act: act.id },
  }));
  expect(await writer.check(act.by, undo)).toEqual([{ is: 'clear' }, { is: 'clear' }]);
  const edited = { ...family, note: 'twin' };
  const other: Act = { id: 'edit', by: { who: { kind: 'person', id: 'kim' }, for_whom: null } };
  write(other, tie_change(0, family, edited));
  const result = write({ ...act, id: 'undo' }, ...undo);
  expect(result.stopped.get(1)).toEqual({ is: 'changed_since', now: edited });
  expect(result.lines).toEqual([]);
  expect(read('mill')[0].tie).toEqual(job);
  expect(read('sue')[0].tie).toEqual(edited);
  const restore = write(
    { ...act, id: 'restore' },
    ...[job, edited].map((t, i): Change<Tie | TieKind> => ({
      ...tie_change(i, t, null),
      way_back: { is: 'restore' },
    })),
  );
  expect(restore.stopped.get(0)?.is).toBe('stays');
  expect(read('jay').map((r) => r.tie)).toEqual([job]);
});

test('one kind edit reaches every flat, can be undone and cannot leave dangling ties', async () => {
  const { write, read, kinds, writer } = home();
  const lease = { id: 'lease', forward: 'Rents', reverse: 'Tenants', carries_messages: true };
  write(act, tie_change(0, null, lease));
  const remove = tie_change(0, lease, null);
  expect(await writer.check(act.by, [remove])).toEqual([{ is: 'clear' }]);
  const rentals = Array.from({ length: 40 }, (_, i) => ({
    id: 'rent' + i,
    from: 'jay',
    to: 'flat' + i,
    kind: lease.id,
  }));
  write({ ...act, id: 'rentals' }, ...rentals.map((r, i) => tie_change(i, null, r)));
  expect(write({ ...act, id: 'delete' }, remove).stopped.get(0)?.is).toBe('refused');
  const revised = { ...lease, reverse: 'Residents', carries_messages: false };
  const result = write({ ...act, id: 'revise' }, tie_change(0, lease, revised));
  expect(result.lines).toHaveLength(1);
  expect(kinds()).toContainEqual(revised);
  for (const rental of rentals)
    expect(read(rental.to)).toMatchObject([
      { tie: rental, label: 'Residents', placement: { kind: 'other' } },
    ]);
  const [line] = result.lines;
  write(
    { ...act, id: 'undo' },
    { ...tie_change(0, line.after, line.before), way_back: { is: 'undo', act: 'revise' } },
  );
  expect(read('flat0')).toMatchObject([
    { label: 'Tenants', placement: { kind: 'carries_messages' } },
  ]);
  const clear = [...rentals.map((r, i) => tie_change(i, r, null)), tie_change(40, lease, null)];
  expect(
    write({ ...act, id: 'clear' }, ...clear.map((c) => ({ ...c, together: 'all' }))).stopped.size,
  ).toBe(0);
  expect(kinds()).not.toContainEqual(lease);
  expect(write({ ...act, id: 'missing' }, tie_change(0, null, rentals[0])).stopped.get(0)?.is).toBe(
    'refused',
  );
});
