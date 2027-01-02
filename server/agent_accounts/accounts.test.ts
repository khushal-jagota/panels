import { account_choice } from './choice.ts';
import { expect, test } from 'vitest';
import { fixture, now } from '../tests/ticket_fixture.ts';
import { mark } from '../agent_sign_ins/data.ts';
import { insert_cloud_computer } from '../cloud/data.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { drivers_json } from '../drivers/http/presentation.ts';
import {
  account_for_start,
  initial_account,
  account_name_to_show,
  accounts_on_machine,
  add_account,
  add_first_accounts,
  change_account,
  list_accounts,
} from './index.ts';

// Risk: two accounts share one login folder, or a new choice silently picks a login.
test('a legacy preference cannot fill an ambiguous choice of account', () => {
  const database = fixture();
  const names = (program: string) =>
    database.read((sql) => list_accounts(sql, program)).map((one) => [one.name, one.is_default]);
  const add = (program: string, name: string) =>
    database.write((tx) => add_account(tx, { program, name, now }));
  const runs = (program: string, account_id: string | null = null) =>
    database.read((sql) =>
      account_for_start(sql, { program, account_id: account_id ?? initial_account(sql, program) }),
    );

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
  // Risk: "Add account" shows for an agent whose accounts nobody proved to stay apart.
  const { drivers } = drivers_json(BUILT_IN_DRIVERS);
  expect(
    drivers
      .filter((driver) => driver.switches_chat_account)
      .map((driver) => driver.driver_kind)
      .sort(),
  ).toEqual(['claude', 'codex']);
  const offered = drivers.filter((driver) => driver.offers_add_account);
  expect(offered.map((driver) => driver.driver_kind).sort()).toEqual(['claude', 'codex']);
  expect(offered.every((driver) => driver.several_accounts)).toBe(true);
  // Risk: a person reads "Signed out" and thinks that the provider ended the login.
  const proven = drivers.filter((driver) => driver.signs_out && !driver.provider_can_list_login);
  expect(proven.map((driver) => driver.driver_kind).sort()).toEqual(['claude', 'codex']);
  // Risk: a sign-out does more than the person read before it.
  const warned = drivers.filter((driver) => driver.sign_out_warning);
  expect(warned.map((driver) => [driver.driver_kind, driver.sign_out_warning]).sort()).toEqual([
    ['codex', 'This can also sign you out of Codex on your other computers.'],
    ['hermes_agent', 'Running Hermes Agent chats of this account stop.'],
  ]);
  const shown = (on = ORIGINAL_MAC_MACHINE_ID) =>
    database.read((sql) => account_name_to_show(sql, 'claude', 'claude', on));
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
  expect(() => database.read((sql) => account_choice(sql, undefined, 'claude', null))).toThrow(
    'Home, Work',
  );
  const maker = database.read((sql) => list_accounts(sql, 'claude_cloud'));
  expect(maker.map((one) => one.name)).toEqual(['Home', 'Work']);
  expect(runs('claude_cloud', maker[1]!.account_id)).toEqual({ account_id: maker[1]!.account_id });
  expect(runs('codex_cloud', maker[1]!.account_id)).toMatchObject({
    refusal: expect.stringContaining('another agent'),
  });
  expect(runs('claude')).toEqual({ account_id: work.account_id });
  expect(runs('claude', 'claude')).toEqual({ account_id: 'claude' });
  expect(runs('codex', work.account_id)).toEqual({
    refusal: 'The account "Work" is for another agent.',
  });
  expect(runs('claude', 'acc_none')).toEqual({ refusal: 'This account does not exist.' });

  // A new cloud destination accepts a named account before the computer is paired.
  const box = database.write((tx) => {
    const machine_id = insert_cloud_computer(tx, null, 0);
    mark(tx, machine_id);
    return machine_id;
  });
  for (const machine_id of [box, 'cloud']) {
    const there = (account_id: string | null) =>
      database.read((sql) =>
        account_for_start(sql, {
          program: 'claude',
          account_id: account_id ?? initial_account(sql, 'claude', machine_id),
          runs_on: machine_id,
        }),
      );
    expect(there('claude')).toEqual({ account_id: 'claude' });
    expect(there(work.account_id)).toEqual({ account_id: work.account_id });
  }
  expect([shown(), shown(box)]).toEqual(['Home', 'Home']);
  expect(database.read((sql) => accounts_on_machine(sql, box, 'claude'))).toEqual(['claude']);
});
