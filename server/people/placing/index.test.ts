import { expect, test } from 'vitest';
import { pages_for_message } from './index.ts';

type Context = Parameters<typeof pages_for_message>[1];
const mine = 'me@home.example';
const address = 'alex@team.example';
const message = {
  at: Date.parse('2027-01-01T23:30:00Z'),
  from: { address },
  to: [{ address: mine }],
  text: 'Personal',
};
const context: Context = {
  time_zone: 'Europe/Berlin',
  own: [mine],
  pages: [{ id: 'alex', addresses: [address] }],
  ties: [],
  deals: [],
};

test('remove own addresses before matching domains, shared addresses and copies', () => {
  const mail = {
    ...message,
    from: { address: mine.toUpperCase() },
    to: [{ address: 'Alex <alex@team.example>' }, { address: 'cc@example.org', role: 'cc' }],
  };
  const pages = [
    ...context.pages,
    { id: 'home', addresses: [mine, '@home.example'] },
    { id: 'team', addresses: ['@TEAM.example'] },
    { id: 'shared', addresses: [address.toUpperCase()] },
    { id: 'copy', addresses: ['cc@example.org'] },
  ];
  expect(pages_for_message(mail, { ...context, pages })).toEqual({
    pages: ['alex', 'team', 'shared', 'copy'],
    unclear: [],
  });
  expect(
    pages_for_message({ ...message, from: { address: 'unknown@example.org' } }, context).pages,
  ).toEqual([]);
});

test('chat numbers match across formats and only direct carrying ties', () => {
  const chat = { ...message, from: { address: '+1 202 555 0100' } };
  expect(
    pages_for_message(chat, {
      ...context,
      pages: [{ id: 'alex', addresses: ['+12025550100'] }],
      ties: [
        { from: 'alex', to: 'sister', kind: 'other' },
        { from: 'alex', to: 'flat', kind: 'carries_messages' },
        { from: 'flat', to: 'building', kind: 'carries_messages' },
      ],
    }).pages,
  ).toEqual(['alex', 'flat']);
});

test('unknown job starts follow the previous last local day, including a return', () => {
  const ties: Context['ties'] = [
    { from: 'alex', to: 'first', kind: 'works_at', end: '2026-12-31' },
    { from: 'alex', to: 'second', kind: 'works_at', end: '2027-01-01' },
    { from: 'alex', to: 'first', kind: 'works_at' },
    { from: 'alex', to: 'parallel', kind: 'works_at', start: '2027-01-02' },
  ];
  const on = (days_ago: number) =>
    pages_for_message({ ...message, at: message.at - days_ago * 86400000 }, { ...context, ties })
      .pages;
  expect(on(10)).toEqual(['alex', 'first']);
  expect(on(1)).toEqual(['alex', 'second']);
  expect(on(0)).toEqual(['alex', 'first', 'parallel']);
});

const old = { page: 'old', list: 'sales', opened: '2026-11-01', ended: '2026-12-30' };
const next = { page: 'next', list: 'sales', opened: '2027-01-03' };
function place(deals: Context['deals'], overrides: Partial<Context> = {}) {
  return pages_for_message(message, {
    ...context,
    deals,
    ties: deals.map(({ page }) => ({ from: 'alex', to: page, kind: 'carries_messages' })),
    ...overrides,
  });
}
test('only the last ended deal continues until the calendar day before the next', () => {
  const earlier = { ...old, page: 'earlier', ended: '2026-12-01' };
  expect(place([earlier, old, { ...next, opened: '2027-01-04' }]).pages).toEqual(['alex', 'old']);
  expect(place([old, next]).pages).toEqual(['alex', 'next']);
  expect(place([old, { ...earlier, ended: old.ended }])).toEqual({
    pages: ['alex'],
    unclear: [{ list: 'sales', pages: ['old', 'earlier'] }],
  });
});

test('a closing day overlaps the next deal without losing other lists or personal mail', () => {
  const deals = [{ ...old, ended: '2027-01-02' }, next, { ...next, list: 'support', page: 'case' }];
  const both = { list: 'sales', pages: ['old', 'next'] };
  expect(place(deals)).toEqual({ pages: ['alex', 'case'], unclear: [both] });
  expect(place(deals, { choices: [both], excluded: ['alex'] })).toEqual({
    pages: ['old', 'next', 'case'],
    unclear: [],
  });
  expect(place(deals, { choices: [{ ...both, pages: [] }] })).toEqual({
    pages: ['alex', 'case'],
    unclear: [],
  });
  expect(
    place([old, { ...next, opened: '2027-02-01' }], { choices: [{ ...both, pages: ['next'] }] }),
  ).toEqual({ pages: ['alex', 'next'], unclear: [] });
});

test('identical local numbers and internal IDs never match pages', () => {
  for (const value of ['2025550100', '123@lid']) {
    expect(
      pages_for_message(
        { ...message, from: { address: value } },
        {
          ...context,
          pages: [{ id: 'alex', addresses: [value] }],
        },
      ).pages,
    ).toEqual([]);
  }
});
