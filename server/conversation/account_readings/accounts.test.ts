import { model } from '../snapshot/catalogs/readers.ts';
import { usage_refresh_pair_key } from '../backend_usage/refresh_run.ts';
import {
  read_account,
  list_readings,
  keep_abilities,
  forget,
  keep_card,
  keep_allowance,
} from './index.ts';
import { expect, test } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import { seed_machine_lease } from '../../machines/fixture.ts';
import {
  BackendStateStore,
  backend_card_state,
  save_machine_model_list,
  models_of_account,
} from '../backend_state.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { Deferred } from '../../core/deferred.ts';
import { usage_window } from '../backend_usage/logic/windows.ts';
import { read_usage_accounts, usage_accounts_json } from '../backend_usage/accounts.ts';
import type { BackendHttpRuntime, BackendSnapshot } from '../snapshot/contracts.ts';
import { snapshot_json, type BackendCard } from '../snapshot/presentation.ts';
import { picker_cards } from '../snapshot/resource_versions.ts';
import { add_account, add_first_accounts } from '../../agent_accounts/index.ts';

const claude = parse_backend_instance_id('claude');
const card = (account_label: string): BackendSnapshot => ({
  backend_key: claude,
  installed: true,
  executable_path: '/machine/claude',
  version: '1',
  identity: {
    status: 'authenticated',
    account_label,
    detail: 'max plan via claude.ai',
    login_command: null,
  },
  available_models: [],
  reasoning_effort_options: [],
  default_model_id: null,
  default_reasoning_effort: null,
  update_advisory: null,
  diagnoses: [],
  models_complete: true,
});
const figures = (used_percent: number, observed_at: string) => ({
  backend_key: claude,
  outcome: 'succeeded' as const,
  detail: null,
  observed_at: new Date(observed_at),
  windows: [
    usage_window({
      id: 'seven_day',
      kind: 'seven_day',
      model_scope: null,
      used_percent,
      resets_at: null,
    }),
  ],
});
const failed = {
  backend_key: claude,
  outcome: 'failed' as const,
  detail: 'No answer.',
  observed_at: null,
  windows: [],
};
const account = { account_label: 'Owner@Example.com', account_detail: 'max plan via claude.ai' };

test('machines share usage by account and keep failures with the account they checked', async () => {
  const database = fixture();
  const state = new BackendStateStore(database);
  const read = () => database.read((sql) => read_usage_accounts(sql, state.usage_refresh.view()));
  const first_figures = figures(40, '2026-12-01T10:00:00Z');
  state.keep_vps_model_list(card(account.account_label));
  state.keep_usage_result(first_figures, HOME_MACHINE_ID, claude, account);
  state.keep_usage_result(failed, HOME_MACHINE_ID, claude, account);

  const other = { ...account, account_label: 'other@example.com' };
  state.keep_vps_model_list(card(other.account_label));
  const by_label = (label: string) =>
    read().accounts.find((entry) => entry.account_label === label);
  expect(by_label(account.account_label)).toMatchObject({
    windows: [{ used_percent: 40 }],
    failure: { outcome: 'failed' },
  });
  expect(state.read_account_usage(claude, HOME_MACHINE_ID, claude)).toMatchObject({
    account_label: other.account_label,
    windows: [],
    failure: null,
  });

  state.keep_vps_model_list(card(account.account_label));
  state.keep_usage_result(failed, HOME_MACHINE_ID, claude, other);
  expect(state.read_account_usage(claude, HOME_MACHINE_ID, claude)).toMatchObject({
    failure: null,
  });
  expect(by_label(other.account_label)?.failure?.outcome).toBe('failed');

  database.write((tx) => {
    seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID);
    save_machine_model_list(
      tx,
      ORIGINAL_MAC_MACHINE_ID,
      card('owner@example.com'),
      card('owner@example.com').backend_key,
    );
  });
  state.keep_usage_result(first_figures, HOME_MACHINE_ID, claude, account);
  state.keep_usage_result(
    figures(55.5, '2026-12-01T11:00:00Z'),
    ORIGINAL_MAC_MACHINE_ID,
    claude,
    account,
  );
  const [merged] = read().accounts;
  expect(read().accounts).toHaveLength(1);
  expect(merged).toMatchObject({
    account_label: 'Owner@Example.com',
    plan: 'Max',
    checking: false,
    failure: null,
  });
  expect(merged!.observed_at).toEqual(new Date('2026-12-01T11:00:00Z'));
  expect(merged!.windows[0]!.used_percent).toBe(55.5);
  expect(usage_accounts_json(read(), ['claude']).accounts[0]!.windows[0]).toMatchObject({
    used_percent: 55.5,
    remaining_percent: 45,
  });
  expect(state.read_account_usage(claude, HOME_MACHINE_ID, claude)).toEqual(merged);

  state.keep_failed_usage(
    failed,
    ORIGINAL_MAC_MACHINE_ID,
    claude,
    new Date('2026-12-01T12:00:00Z'),
  );
  expect(read().accounts[0]!.failure).toBeNull();
  state.keep_failed_usage(failed, HOME_MACHINE_ID, claude, new Date('2026-12-01T12:05:00Z'));
  expect(read().accounts[0]!.failure).toMatchObject({
    outcome: 'failed',
    failed_at: new Date('2026-12-01T12:05:00Z'),
  });
  expect(read().accounts[0]!.windows[0]!.used_percent).toBe(55.5);

  const answers = new Map(
    [HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID].map((id) => [id, new Deferred<void>()]),
  );
  const asked: string[] = [];
  const pairs = [...answers.keys()].map((machine_id) => ({
    machine_id,
    backend_key: claude,
    account_id: claude,
  }));
  let announced = 0;
  const refresh = (pair: { machine_id: string }) => {
    asked.push(pair.machine_id);
    return answers.get(pair.machine_id)!.promise;
  };
  const first = state.usage_refresh.start(pairs, refresh, () => announced++);
  const joined = state.usage_refresh.start(pairs, refresh, () => announced++);
  expect(joined).toBe(first);
  expect(read().refresh).toEqual({ running: true, accounts_checking: 1, accounts_in_run: 1 });
  state.keep_usage_result(figures(60, '2026-12-01T13:00:00Z'), HOME_MACHINE_ID, claude, account);
  answers.get(HOME_MACHINE_ID)!.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(read().accounts[0]).toMatchObject({ checking: true, failure: null });
  answers.get(ORIGINAL_MAC_MACHINE_ID)!.resolve();
  await first;
  expect(asked).toEqual([HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID]);
  expect(read().refresh).toEqual({ running: false, accounts_checking: 0, accounts_in_run: 0 });
  expect(read().accounts[0]).toMatchObject({ checking: false, failure: null });
  expect(read().accounts[0]!.windows[0]!.used_percent).toBe(60);
  expect(announced).toBe(4);

  // A second folder on this machine can name the same login and supply another model.
  const primary = { machine_id: HOME_MACHINE_ID, backend_key: claude, account_id: claude };
  const second = { ...primary, account_id: 'second' };
  const current = {
    ...card(account.account_label),
    available_models: [model({ model_id: 'current' })],
  };
  const extra = { ...current, available_models: [model({ model_id: 'extra' })] };
  database.write((tx) => {
    keep_card(tx, primary, { snapshot: current });
    keep_card(tx, second, { snapshot: extra });
    keep_allowance(tx, second, { ...figures(70, '2026-12-01T14:00:00Z'), account });
    expect(models_of_account(tx, second, extra).map((m) => m.model_id)).toEqual([
      'extra',
      'current',
    ]);
    expect(models_of_account(tx, primary, current).map((m) => m.model_id)).toEqual([
      'current',
      'extra',
    ]);
  });
  expect(read().accounts).toMatchObject([{ windows: [{ used_percent: 70 }] }]);

  // Without email, progress, failures and deletion must stay with one folder.
  const anonymous = { account_label: null, account_detail: null };
  database.write((tx) => {
    forget(tx, { machine_id: ORIGINAL_MAC_MACHINE_ID });
    for (const [key, percent] of [
      [primary, 10],
      [second, 20],
    ] as const) {
      keep_card(tx, key, { snapshot: { ...current, identity: null } });
      keep_allowance(tx, key, { ...figures(percent, '2026-12-01T15:00:00Z'), account: anonymous });
    }
    const source = read_account(tx, second).source;
    keep_card(tx, second, { snapshot: { ...extra, identity: null } });
    const abilities = { can_sign_in: true, reports_allowance_usage: true };
    expect(keep_abilities(tx, second, abilities, source)).toBe(false);
    expect(keep_abilities(tx, second, abilities, read_account(tx, second).source)).toBe(true);
    keep_allowance(tx, second, { ...failed, account: anonymous });
    expect(read_account(tx, primary).failure).toBeNull();
    expect(read_account(tx, second).failure?.outcome).toBe('failed');
    keep_allowance(tx, second, { ...failed, outcome: 'unsupported', account: anonymous });
    expect(read_account(tx, second).failure).toBeNull();
  });
  const pending = new Set([usage_refresh_pair_key(second)]);
  const active = database.read((sql) =>
    read_usage_accounts(sql, { members: [primary, second], pending }),
  );
  expect(active.refresh).toEqual({ running: true, accounts_in_run: 2, accounts_checking: 1 });
  expect(active.accounts.map((row) => [row.windows[0].used_percent, row.checking])).toEqual([
    [10, false],
    [20, true],
  ]);
  // The apps draw one row for each account, so a card must tell apart no login and old machine code.
  database.write((tx) => {
    add_first_accounts(tx, 0);
    const { account_id } = add_account(tx, { program: claude, name: 'Work', now: 1 });
    const program = { backend_key: claude, installed: true } as BackendCard;
    const runtime = {
      driver_of: () => null,
      machine_catalog: () => null,
    } as unknown as BackendHttpRuntime;
    const work = () => picker_cards(runtime, tx, HOME_MACHINE_ID, [program])[0]!.accounts?.[1];
    expect(work()).toMatchObject({ name: 'Work', readiness: { selectable: false } });
    expect(work()!.readiness.reason).toMatch(/^Update Regular Staff on .+ first\.$/);
    seed_machine_lease(tx, HOME_MACHINE_ID);
    tx.run(
      "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true'))",
    );
    expect(work()).toMatchObject({
      readiness: { selectable: false, login: { state: 'signed_out' } },
    });
    const key = { ...primary, account_id };
    keep_card(tx, key, { snapshot: current });
    // The account works without a reading of its limits, so a person can choose it.
    keep_allowance(tx, key, { ...failed, account });
    expect(work()).toMatchObject({
      readiness: { selectable: true, login: { state: 'signed_in' } },
    });
    // An unused account has no reset time yet. Older apps cannot read such a limit on the card.
    keep_allowance(tx, key, { ...figures(0, '2026-12-01T16:00:00Z'), account });
    expect(work()?.cached_usage?.windows).toMatchObject([
      { remaining_percent: 100, resets_at: null },
    ]);
    const machine_card = snapshot_json(
      current,
      backend_card_state(tx),
      { driver: null, can_sign_in: true, reports_allowance_usage: true },
      HOME_MACHINE_ID,
      account_id,
    );
    expect(machine_card.cached_usage?.windows).toEqual([]);
    keep_card(tx, primary, { snapshot: current });
    const usage = usage_accounts_json(read_usage_accounts(tx, null), [claude]);
    const named = usage.accounts.map((entry) => entry.account_names);
    expect(named).toContainEqual(['Personal', 'Work']);
    keep_card(tx, primary, { snapshot: { ...current, identity: null } });
    forget(tx, { account_id });
  });
  database.write((tx) => {
    forget(tx, { account_id: second.account_id });
    expect(list_readings(tx, { program: claude })).toMatchObject([
      {
        ...primary,
        figures: { windows: [{ used_percent: 10 }] },
        snapshot: { available_models: [{ model_id: 'current' }] },
      },
    ]);
  });
});

// Risk: Usage lists a backend that the owner never used, or blames a machine that answered. The
// test above has figures for every account, so it proves neither.
test('a backend without figures shows only when it reports usage and is signed in', () => {
  const database = fixture();
  const state = new BackendStateStore(database);
  const keep = (detail: string, outcome: 'unavailable' | 'unauthenticated' = 'unavailable') =>
    state.keep_usage_result({ ...failed, outcome, detail }, HOME_MACHINE_ID, claude);
  const reports = (reports_allowance_usage: boolean) =>
    state.keep_machine_capabilities(HOME_MACHINE_ID, claude, {
      can_sign_in: false,
      reports_allowance_usage,
    });
  const accounts = () =>
    usage_accounts_json(
      database.read((sql) => read_usage_accounts(sql, null)),
      ['claude'],
    ).accounts;
  const signed_in = card(account.account_label);

  state.keep_vps_model_list(signed_in);
  keep('This backend does not report allowance.');
  expect(accounts()).toEqual([]);
  reports(false);
  expect(accounts()).toEqual([]);

  reports(true);
  keep('The machine is unavailable.');
  expect(accounts()[0]?.failure?.reason).toBe('the machine is unavailable');
  keep('Claude is not installed.');
  expect(accounts()[0]?.failure?.reason).toBe('Claude is not installed');

  keep('Sign in.', 'unauthenticated');
  const signed_out = { ...signed_in.identity!, status: 'unauthenticated' as const };
  state.keep_vps_model_list({ ...signed_in, identity: { ...signed_out, account_label: null } });
  expect(accounts()).toEqual([]);
  state.keep_vps_model_list({ ...signed_in, installed: false, identity: null });
  expect(accounts()).toEqual([]);

  // Once it had figures, a later sign-out keeps them and says so.
  state.keep_usage_result(figures(40, '2026-12-01T10:00:00Z'), HOME_MACHINE_ID, claude, account);
  keep('Sign in.', 'unauthenticated');
  expect(accounts()[0]).toMatchObject({
    windows: [{ used_percent: 40 }],
    failure: { reason: 'not signed in' },
  });

  // An answer without figures keeps the last ones of this login, and it is no failure.
  const none = { ...figures(0, '2026-12-02T10:00:00Z'), windows: [] };
  state.keep_vps_model_list(signed_in);
  state.keep_usage_result(none, HOME_MACHINE_ID, claude, account);
  expect(accounts()).toMatchObject([{ windows: [{ used_percent: 40 }], failure: null }]);

  // Risk: a machine without a login for an added account shows the account a second time.
  const id = database.write((tx) => {
    forget(tx, { account_id: claude });
    add_first_accounts(tx, 0);
    for (const machine_id of [HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID]) {
      seed_machine_lease(tx, machine_id);
      const key = { machine_id, backend_key: claude, account_id: claude };
      const abilities = { can_sign_in: true, reports_allowance_usage: true };
      keep_abilities(tx, key, abilities, read_account(tx, key).source);
    }
    return add_account(tx, { program: claude, name: 'Work', now: 1 }).account_id;
  });
  const answer = (machine_id: string, result: Parameters<typeof keep_allowance>[2]) =>
    database.write((tx) =>
      keep_allowance(tx, { machine_id, backend_key: claude, account_id: id }, result),
    );
  const nobody = { account_label: null, account_detail: null };
  const no_login = { ...failed, outcome: 'unauthenticated' as const, account: nobody };
  answer(HOME_MACHINE_ID, no_login);
  answer(ORIGINAL_MAC_MACHINE_ID, no_login);
  expect(accounts()).toMatchObject([
    { account_names: ['Work'], windows: [], failure: { reason: 'not signed in' } },
  ]);
  database.write((tx) =>
    keep_card(
      tx,
      { machine_id: HOME_MACHINE_ID, backend_key: claude, account_id: id },
      { snapshot: signed_in },
    ),
  );
  answer(HOME_MACHINE_ID, { ...none, account });
  for (const other of [no_login, { ...failed, outcome: 'unavailable' as const, account: nobody }]) {
    answer(ORIGINAL_MAC_MACHINE_ID, other);
    expect(accounts()).toMatchObject([
      { account_label: account.account_label, windows: [], failure: null },
    ]);
  }
  // A real failure still shows, and it names no age of figures that are not there.
  answer(HOME_MACHINE_ID, { ...failed, account });
  expect(accounts()).toMatchObject([
    { observed_at: null, failure: { reason: 'the provider did not answer' } },
  ]);
});
