import { expect, test } from 'vitest';
import { fixture, now } from '../tests/ticket_fixture.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import {
  account_for_start,
  account_name_to_show,
  add_account,
  add_first_accounts,
  change_account,
  list_accounts,
} from './index.ts';

// Risk: two accounts share one login folder, or a program loses the account that runs by default.
test('each program has one default account, and only a program that keeps logins apart takes more', () => {
  const database = fixture();
  const names = (program: string) =>
    database.read((sql) => list_accounts(sql, program)).map((one) => [one.name, one.is_default]);
  const add = (program: string, name: string) =>
    database.write((tx) => add_account(tx, { program, name, now }));
  const runs = (program: string, account_id: string | null = null) =>
    database.read((sql) => account_for_start(sql, { program, account_id }));

  // Before the first start of the new server there is no row, and the login of today still runs.
  database.write((tx) => tx.run('DELETE FROM agent_accounts'));
  expect(runs('claude')).toEqual({ account_id: 'claude' });
  for (let start = 0; start < 2; start++) database.write((tx) => add_first_accounts(tx, now));
  for (const { driver_kind, manifest } of BUILT_IN_MANIFESTS) {
    expect(names(driver_kind)).toEqual([['Personal', true]]);
    if (manifest.accounts === 'one')
      expect(() => add(driver_kind, 'Work')).toThrow(/can have one account only\.$/);
  }
  expect(BUILT_IN_MANIFESTS.some(({ manifest }) => manifest.accounts === 'one')).toBe(true);
  const shown = () => database.read((sql) => account_name_to_show(sql, 'claude', 'claude'));
  expect(shown()).toBeNull();

  const work = add('claude', 'Work');
  expect(shown()).toBe('Personal');
  for (const taken of ['work', 'PERSONAL'])
    expect(() => add('claude', taken)).toThrow('Another account has this name.');
  // The command takes a name or an ID, and "claude" is the ID of the first account.
  for (const id of ['claude', 'Claude', 'CODEX']) {
    expect(() => add('claude', id)).toThrow('This name is the ID of another account.');
    expect(() => database.write((tx) => change_account(tx, work.account_id, { name: id }))).toThrow(
      'This name is the ID of another account.',
    );
  }
  database.write((tx) => change_account(tx, 'claude', { name: 'Claude' }));
  for (const wrong of ['', ' Work', 'a"b', 'W'.repeat(25)])
    expect(() => add('claude', wrong)).toThrow('A name of an account has letters');
  database.write((tx) => change_account(tx, 'claude', { name: 'Home' }));
  database.write((tx) => change_account(tx, work.account_id, { is_default: true }));
  // The first accounts are added at each start of the server, and must not undo a choice.
  database.write((tx) => add_first_accounts(tx, now));
  expect(names('claude')).toEqual([
    ['Home', false],
    ['Work', true],
  ]);
  expect(runs('claude')).toEqual({ account_id: work.account_id });
  expect(runs('claude', 'claude')).toEqual({ account_id: 'claude' });
  expect(runs('codex', work.account_id)).toEqual({
    refusal: 'The account "Work" is for another agent.',
  });
  expect(runs('claude', 'acc_none')).toEqual({ refusal: 'This account does not exist.' });
});
