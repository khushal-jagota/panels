import { install_setup, change_setup } from '../packages/install.ts';
import { record_added_package } from '../packages/data.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { CHIEF, PlannerError, type Principal } from '../core/contracts.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import type { ActionAnswer, ActionRequest, Caller } from '../connections/contracts.ts';
import { create_manager, set_manager_settled } from '../managers/data.ts';
import { delete_ticket_records } from '../tickets/data/index.ts';
import { monotonic_seconds } from '../lifecycle/configuration.ts';
import { create_small_agent } from '../small_agent/index.ts';
import type { AnyAgentDriver } from '../drivers/core/driver.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';
import * as watches from '../watches/data.ts';
import { settle_command, waiting_commands } from '../command_approvals/data.ts';
import { control } from '../schedules/control.ts';
import { IDLE_SWEEP } from '../watches/guide.ts';
import { idle_agents } from '../watches/idle_agents.ts';
import { WatchRunner } from '../watches/runner.ts';
import watch_helpers from '../watches/helpers.ts';
import type { ScriptJob, ScriptOutcome, ScriptRunner } from '../script_runner/index.ts';
import { ScriptFailure } from '../script_runner/child_contracts.ts';
import type { ScriptFault } from '../script_runner/contracts.ts';
import { parse_runtime_json, stringify_runtime_json } from '../script_runner/json.ts';
import { service_reads } from '../watches/logic/totals.ts';
import { create, fixture, fixture_path } from './ticket_fixture.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
const START = Date.parse('2026-10-14T12:00:00Z') / 1000;
const OWNER_CALLER = { kind: 'owner', id: 'owner' } as Principal;

const over_the_wire = (value: unknown) => parse_runtime_json(stringify_runtime_json(value));
/** Runs a script as its process does, with the real helpers and the same JSON in both directions. */
async function run_here(job: ScriptJob): Promise<ScriptOutcome> {
  const kit = watch_helpers({
    context: over_the_wire(job.context),
    limits: job.limits,
    freeze: (value) => value,
    async call(operation, values) {
      const { value = null, fault } = await job.operations[operation]!(
        over_the_wire(values) as Record<string, unknown>,
      );
      if (fault) throw new ScriptFailure(over_the_wire(fault) as ScriptFault);
      return over_the_wire(value);
    },
  });
  const outcome = { fault: null, value: null, metrics: {} as ScriptOutcome['metrics'] };
  try {
    const script = await import('data:text/javascript,' + encodeURIComponent(job.text));
    return { ...outcome, value: over_the_wire(kit.returned!(await script.default(kit.helpers))) };
  } catch (error) {
    if (!(error instanceof ScriptFailure)) throw error;
    return { ...outcome, fault: error.detail };
  }
}
/**
 * The service is invented. The database and the runner are real. A look has a real process the
 * first time that a script meets an answer of the service. A process start is most of the time of
 * a look, so later looks at the same answer run here.
 */
function home() {
  const database = fixture();
  const clock = new TestClock(new Date(START * 1000).toISOString());
  database.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model) VALUES(1,'codex','sample-primary')",
    ),
  );
  const manager: Principal = {
    kind: 'manager',
    id: database.write((tx) =>
      create_manager(tx, { title: 'Store', project_id: 'project_vylo', clock }),
    ).id,
  };
  const service = {
    calls: [] as { caller: Caller; request: ActionRequest }[],
    answer: NO_NEWS as () => Promise<ActionAnswer>,
  };
  const asked: { login?: string; model: string; reasoning: string; instructions: string }[] = [];
  const driver = {
    driver_kind: 'sample',
    client: { label: 'Sample' },
    async answer_question(
      call: (typeof asked)[number] & { message: string },
      host: { environment: { LOGIN: string }; report_cost?: (cost: number) => void },
    ) {
      if (call.model !== 'unpriced') host.report_cost?.(0.001);
      asked.push({ ...call, login: host.environment.LOGIN });
      if (call.message.includes('Can the wait end?'))
        return call.message.includes('Odd answer') ? 'Maybe later' : 'stuck';
      return call.message.includes('broken') ? 'Yes.' : 'no';
    },
  } as unknown as AnyAgentDriver;
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  const runner = new WatchRunner({
    database,
    clock,
    config,
    changes: new ChangeSignal(),
    saved_keys: saved_keys_at(database, config.db_path, 100),
    small_agent: create_small_agent(
      [driver],
      new OneShotChildren(),
      () => [
        { account_id: 'sample', name: 'Home' },
        { account_id: 'second', name: 'Studio' },
      ],
      async (_, id) => ({ LOGIN: id }),
    ),
    connections: {
      only_reads: () => Promise.reject(new Error('A look does not ask this.')),
      accounts: {
        find: (named: string) => {
          if (named !== 'mail')
            throw new PlannerError('not_found', 'Nothing is connected as that.');
          return { account_id: 'account-1', service: 'mail', service_name: 'Mail' } as never;
        },
      },
      async run(caller, request) {
        service.calls.push({ caller, request });
        return await service.answer();
      },
    },
    assert_database_owned() {},
  });
  const scripts = (runner as unknown as { looks: { runner: ScriptRunner } }).looks.runner;
  const in_a_process = scripts.run.bind(scripts);
  const met = new Map<string, Set<unknown>>();
  vi.spyOn(scripts, 'run').mockImplementation((job) => {
    const answers = met.get(job.text) ?? new Set();
    met.set(job.text, answers);
    if (answers.has(service.answer)) return run_here(job);
    answers.add(service.answer);
    return in_a_process(job);
  });
  cleanups.push(async () => {
    runner.stop({ deadline: monotonic_seconds() + 5 });
    await runner.settled();
  });
  const run = async (at = clock.nowUnix()) => {
    clock.set(new Date(at * 1000).toISOString());
    runner.poll(database, clock);
    await runner.settled();
  };
  const now = () => clock.nowUnix();
  const show = (name = 'news', actor = manager) =>
    database.read((sql) => watches.show(sql, actor, name));
  const save = (text: string, name = 'news', actor = manager) =>
    database.write((tx) => watches.save(tx, actor, name, { text, every_minutes: 1 }, now()));
  const turn = (on: boolean, actor = manager, name = 'news') =>
    database.write((tx) =>
      watches.switch_script(tx, actor, actor.kind === 'owner' ? show(name).id : name, on, now()),
    );
  const try_it = async (name = 'news', actor = manager) => {
    database.write((tx) => watches.ask_for_test(tx, actor, name, null, now()));
    await run();
    return show(name, actor).test!;
  };
  const start = async (text: string, name = 'news', actor = manager) => {
    save(text, name, actor);
    expect(await try_it(name, actor)).toMatchObject({ state: 'passed' });
    turn(true, actor, name);
  };
  const notes = () =>
    database.read((sql) =>
      sql.all<{ recipient_id: string; summary: string }>(
        "SELECT recipient_id,summary FROM needs WHERE kind='watch_notice' ORDER BY rowid",
      ),
    );
  const tickets = () =>
    database.read((sql) => sql.all<{ id: string }>('SELECT id FROM tickets ORDER BY rowid'));
  return {
    ...{ database, clock, runner, manager, service, asked },
    ...{ run, show, save, turn, try_it, start, notes, tickets },
  };
}
const NEWS = (events: unknown[]): ActionAnswer => ({ state: 'done', result: { events } });
const NO_NEWS = async () => NEWS([]);

// Risk: news comes two times, or it is lost, or a test already acts.
test('a script wakes its Manager one time for the same news, and a test does nothing', async () => {
  const h = home();
  for (const field of ['', "account_id:'gone',"]) {
    h.save(
      `export default async ({ask_agent})=>{await ask_agent({${field}model:'small',reasoning:'low',text:'Notice',question:'Has it arrived?'})}`,
      'missing',
    );
    expect(await h.try_it('missing')).toMatchObject({
      state: 'failed',
      fault: { code: 'small_agent_failed' },
      usage: { calls: 0 },
    });
  }
  expect(h.asked).toHaveLength(0);
  const old = home();
  const question =
    "export default async ({ask_agent})=>{await ask_agent({model:'small',reasoning:'low',text:'Notice',question:'Has it arrived?'})}";
  old.save(question);
  old.database.write((tx) =>
    tx.run("UPDATE watch_scripts SET legacy_account_id='sample' WHERE name='news'"),
  );
  expect(await old.try_it()).toMatchObject({ state: 'passed' });
  old.turn(true);
  old.save(question.replace('Notice', 'Edited'));
  expect(await old.try_it()).toMatchObject({ state: 'failed', usage: { calls: 0 } });
  await old.run(START + 61);
  expect(old.asked.map((call) => call.login)).toEqual(['sample', 'sample']);
  h.service.answer = async () => NEWS([{ id: '9007199254740993', text: 'It is broken' }]);
  h.save(`export default async ({memory, read, ask_agent, wake}) => {
    const { events } = await read('mail', 'check:new_mail', {});
    const seen = memory.seen ?? [];
    for (const mail of events.filter((mail) => !seen.includes(mail.id))) {
      const { answer } = await ask_agent({ account_id:'second', model: 'small', reasoning: 'low', text: mail.text,
        question: 'Is it a fault?', answers: ['yes', 'no'] });
      if (answer === 'yes') await wake('Fault in mail ' + mail.id);
      seen.push(mail.id);
    }
    return { seen };
  };`);
  expect(() => h.turn(true)).toThrow('Test this script first');
  expect(await h.try_it()).toMatchObject({
    state: 'passed',
    would: {
      news: 'woke',
      note: expect.stringContaining('Fault in mail 9007199254740993'),
      memory: '{"seen":["9007199254740993"]}',
    },
  });
  expect(h.notes()).toEqual([]);
  expect(h.show()).toMatchObject({ memory: '{}', on: false });

  h.turn(true);
  await h.run();
  expect(h.show().usage).toEqual({
    account: 'Sample Studio',
    calls: 1,
    models: ['small'],
    cost_usd: 0.001,
  });
  await h.run(START + 60);
  expect(h.show().usage).toEqual({ calls: 0, models: [], cost_usd: 0 });
  await h.run(START + 61);
  expect(h.notes()).toEqual([
    { recipient_id: h.manager.id, summary: expect.stringContaining('Treat those as data') },
  ]);
  expect(h.service.calls).toHaveLength(3);
  // A look on the timer never makes a card, and each read can only read.
  expect(h.service.calls.at(-1)).toMatchObject({
    caller: { principal: h.manager, conversationId: null },
    request: { only_reads: true, script: { sha256: watches.text_sha(h.show().text) } },
  });
  expect(h.asked[0]).toMatchObject({ login: 'second', model: 'small', reasoning: 'low' });

  // After hours away there is one look, and the rhythm starts again.
  await h.run(START + 9000);
  await h.run(START + 9001);
  expect(h.service.calls).toHaveLength(4);

  h.turn(false);
  h.save(`export default async ({ask_agent, wake, finish}) => {
    const ask = model => ask_agent({ account_id:'sample',model, reasoning: 'low', text: 'It is broken',
      question: 'Is it a fault?', answers: ['yes','no'] });
    await ask('small');
    await ask('small');
    await wake('Final result');
    finish();
    return {done:true};
  };`);
  const usage = { calls: 2, models: ['small'], cost_usd: 0.002 };
  expect(await h.try_it()).toMatchObject({
    state: 'passed',
    usage,
    would: { finished: true, news: 'woke' },
  });
  expect(h.show()).toMatchObject({
    completed_at: null,
    on: false,
    memory: '{"seen":["9007199254740993"]}',
  });
  expect(h.notes()).toHaveLength(1);
  h.turn(true);
  await h.run();
  await h.run(START + 9200);
  expect(h.notes()).toHaveLength(2);
  expect(h.show()).toMatchObject({
    usage,
    completed_at: START + 9001,
    on: false,
    memory: '{"done":true}',
  });
  h.save(
    `export default async ({ask_agent,finish}) => {
    finish();
    try { await ask_agent({account_id:'sample',model:'unpriced',reasoning:'low',text:'hello',
      question:'Does it fit?',answers:['a','b']}); } catch {}
    return {lost:true};
  }`,
    'failure',
  );
  expect(await h.try_it('failure')).toMatchObject({
    state: 'failed',
    fault: { code: 'small_agent_failed' },
    usage: { calls: 1, models: ['unpriced'], cost_usd: null },
  });
  expect(h.show('failure').memory).toBe('{}');

  // A failed one-time check remains visible and retries without losing the finding.
  const c = home();
  const clock = c.database.write((tx) =>
    watches.save(
      tx,
      c.manager,
      'clock',
      {
        timing: { once: '2026-10-14', times: ['12:01'], zone: 'UTC' },
        text: `export default async ({read,wake}) => {
      await read('mail','list');
      await wake('Arrival confirmed');
      return {found:true};
    }`,
      },
      START,
    ),
  );
  expect(await c.try_it('clock')).toMatchObject({ state: 'passed' });
  const change = (actor: Principal, fields: Record<string, unknown>) =>
    c.database.write((tx) =>
      control(tx, actor, { kind: 'script', id: clock.id, ...fields }, c.clock.nowUnix()),
    );
  const stranger: Principal = { kind: 'manager', id: 'elsewhere' };
  expect(() => change(stranger, { on: true })).toThrow('Script not found');
  change(c.manager, { on: true });
  change(OWNER_CALLER, { times: ['12:02'] });
  await c.run(START + 60);
  expect(c.notes()).toHaveLength(0);
  c.service.answer = async () => ({
    state: 'failed',
    code: 'down',
    status: 500,
    headers: {},
    message: 'Unavailable',
  });
  await c.run(START + 120);
  expect(c.show('clock')).toMatchObject({ on: true, memory: '{}', broken: { since: START + 120 } });
  c.service.answer = NO_NEWS;
  await c.run(START + 419);
  expect(c.notes()).toHaveLength(0);
  await c.run(START + 420);
  expect(c.show('clock')).toMatchObject({
    on: false,
    memory: '{"found":true}',
    completed_at: START + 420,
    broken: null,
  });
  await c.run(START + 86400);
  expect(c.notes()).toHaveLength(1);

  const retry = home();
  const once = retry.database.write((tx) =>
    watches.save(
      tx,
      retry.manager,
      'once',
      {
        text: `export default async ({ask_agent,read}) => {
      await ask_agent({account_id:'sample',model:'small',reasoning:'low',text:'Notice',question:'Has it arrived?'});
      await read('mail','list');
    }`,
        timing: { once: '2026-10-14', times: ['12:01'], zone: 'UTC' },
      },
      START,
    ),
  );
  expect(await retry.try_it('once')).toMatchObject({ state: 'passed' });
  retry.turn(true, retry.manager, 'once');
  retry.asked.length = 0;
  retry.service.answer = async () => ({
    state: 'failed',
    code: 'down',
    status: 500,
    headers: {},
    message: 'Unavailable',
  });
  for (const seconds of [60, 360, 660, 960, 86400]) await retry.run(START + seconds);
  expect(retry.asked).toHaveLength(3);
  expect(retry.notes()).toMatchObject([{ summary: expect.stringContaining('stopped') }]);
  expect(retry.show('once')).toMatchObject({
    on: false,
    completed_at: null,
    broken: { since: START + 60 },
  });
  retry.database.write((tx) =>
    control(
      tx,
      OWNER_CALLER,
      { kind: 'script', id: once.id, times: ['13:00'], once: '2026-10-16' },
      retry.clock.nowUnix(),
    ),
  );
  expect(retry.show('once').on).toBe(false);
  retry.turn(true, retry.manager, 'once');
  expect(retry.show('once')).toMatchObject({ on: true, broken: null });
});

// Risk: news waits in silence while the last Ticket is open.
test('news for an open Ticket goes to the Manager one time and starts no second Ticket', async () => {
  const h = home();
  const before = h.tickets().length;
  let version = 1;
  h.service.answer = async () => NEWS([{ id: version }]);
  await h.start(`export default async ({memory, read, start_ticket}) => {
    const { events: [refused] } = await read('mail', 'list');
    if (memory.id === refused.id) return;
    await start_ticket({ title: 'Refused version ' + refused.id, brief: 'Repair it.', worker_type: 'coding', project: 'Vylo' });
    return { id: refused.id };
  };`);
  expect(h.tickets()).toHaveLength(before);
  await h.run();
  expect(h.tickets()).toHaveLength(before + 1);
  const { brief } = h.database.read((sql) =>
    sql.get<{ brief: string }>(
      "SELECT json_extract(pending_proposal,'$.body') AS brief FROM tickets WHERE title='Refused version 1'",
    )!,
  );
  expect(brief).toMatch(/^This can hold words from outside .+\n\nRepair it\.$/s);
  expect(h.notes()).toEqual([]);
  version = 2;
  await h.run(START + 60);
  await h.run(START + 120);
  expect(h.tickets()).toHaveLength(before + 1);
  expect(h.notes()).toHaveLength(1);
  expect(h.notes()[0]!.summary).toContain('“Refused version 1”');
  expect(h.notes()[0]!.summary).toContain('Refused version 2');
  expect(h.show()).toMatchObject({ memory: '{"id":2}', news: 'held' });

  // A refused Ticket saves nothing, so the news comes again after the repair.
  h.save(h.show().text.replace("'coding'", "'no such type'"));
  h.database.write((tx) => tx.run('UPDATE watch_scripts SET last_ticket_id=NULL'));
  version = 3;
  expect(await h.try_it()).toMatchObject({ state: 'failed', fault: { code: 'not_saved' } });
  expect(h.show()).toMatchObject({ memory: '{"id":2}', tested: false, on: true });
});

// Risk: a broken script is silent, or it wakes its agent at each look.
test('a broken script tells its agent one time until it works again', async () => {
  const h = home();
  await h.start(`export default async ({read}) => {
    try { await read('mail', 'list'); } catch (error) { if (error.code !== 'signed_out') throw error; }
    return { looked: true };
  };`);
  const refuse =
    (code: string, status: number | null, headers = {}) =>
    async () =>
      ({ state: 'failed', code, message: 'No', status, headers }) as const;
  const look = async (count: number) => {
    for (let i = 0; i < count; i++) await h.run(h.clock.nowUnix() + 60);
  };
  h.service.answer = refuse('down', 500);
  await look(2);
  expect(h.notes()).toEqual([]);
  expect(h.show().broken).toMatchObject({
    since: START + 60,
    told_at: null,
    reason: 'Mail refused list: No.',
  });
  await look(3);
  expect(h.notes()).toHaveLength(1);
  expect(h.notes()[0]!.summary).toMatch(/is broken.+words from outside.+Mail refused list: No\./s);
  h.service.answer = NO_NEWS;
  await look(1);
  expect(h.show().broken).toBeNull();

  // A script cannot hide that the account is signed out, because its memory would skip news.
  h.service.answer = refuse('signed_out', null);
  await look(2);
  expect(h.notes()).toHaveLength(2);
  expect(h.notes()[1]!.summary).toContain('staff service request mail');

  // A pause that the service asks for is no fault, and each script on the account keeps to it.
  h.service.answer = NO_NEWS;
  await look(1);
  await h.start(h.show().text, 'second');
  h.service.answer = refuse('slow', 429, { 'retry-after': '300' });
  await h.run(h.clock.nowUnix() + 60);
  const calls = h.service.calls.length;
  await look(3);
  expect(h.service.calls).toHaveLength(calls);
  expect(h.show()).toMatchObject({ broken: null, waits_until: expect.any(Number) });
  h.service.answer = NO_NEWS;
  await look(3);
  expect(h.service.calls.length).toBeGreaterThan(calls);
  expect(h.notes()).toHaveLength(2);

  // An error of ours does not read as a mistake of the script.
  h.service.answer = async () => {
    throw new TypeError('ours');
  };
  await look(1);
  expect(h.show().broken!.reason).toContain('Regular Staff itself failed here.');

  const repaired = home();
  await repaired.start('export default async ({read})=>{await read("mail","list")}');
  const fail_at = (at: number) =>
    repaired.database.write((tx) => {
      const row = watches.due_scripts(tx, at)[0]!;
      watches.finish_failed_look(tx, row, { code: 'service_failed', message: 'No answer.' }, at);
    });
  const fail_three = () => {
    for (let i = 0; i < 3; i++) {
      repaired.clock.set(new Date((repaired.clock.nowUnix() + 60) * 1000).toISOString());
      fail_at(repaired.clock.nowUnix());
    }
  };
  fail_three();
  expect(repaired.notes()).toHaveLength(1);
  repaired.save('export default async ({read})=>{await read("mail","check")}');
  expect((await repaired.try_it()).state).toBe('passed');
  expect(repaired.show().broken).toBeNull();
  fail_three();
  expect(repaired.notes()).toHaveLength(2);
  repaired.turn(false);
  repaired.turn(true);
  expect(repaired.show().broken).toBeNull();
  fail_three();
  expect(repaired.notes()).toHaveLength(3);

  const recovered = home();
  await recovered.start(`export default async ({read,memory,wake})=>{
    try { await read('mail','list') } catch { await wake('Using saved mail') }
    return {checked:(memory.checked??0)+1}
  }`);
  recovered.service.answer = refuse('missing', 404);
  await recovered.run();
  expect(recovered.show()).toMatchObject({ broken: null, memory: '{"checked":1}' });
  expect(recovered.notes()).toHaveLength(1);

  for (const repeat of [{ daily: true }, { weekly: ['thursday'] }]) {
    const now = repaired.clock.nowUnix();
    repaired.turn(false);
    repaired.database.write((tx) =>
      watches.save(
        tx,
        repaired.manager,
        'news',
        { timing: { ...repeat, times: ['12:00'], zone: 'UTC' } },
        now,
      ),
    );
    repaired.turn(true);
    const before = repaired.notes().length;
    fail_at(START + 86400);
    expect(repaired.notes()).toHaveLength(before + 1);
    fail_at(START + 8 * 86400);
    expect(repaired.notes()).toHaveLength(before + 1);
  }

  // Risk: a look that cannot be saved starts again at each poll and reads the service without end.
  const refuse_write = (on: string) =>
    h.database.write((tx) =>
      tx.run(`CREATE TRIGGER refused BEFORE ${on} BEGIN SELECT RAISE(ABORT, 'ours'); END`),
    );
  for (const on of ['UPDATE OF memory ON watch_scripts', 'UPDATE OF fault ON watch_scripts']) {
    h.service.answer = NO_NEWS;
    refuse_write(on);
    await look(1);
    const reads = h.service.calls.length;
    await h.run();
    await h.run(h.clock.nowUnix() + 5);
    expect(h.service.calls).toHaveLength(reads);
    h.database.write((tx) => tx.run('DROP TRIGGER refused'));
    expect(h.show()).toMatchObject({
      memory: '{"looked":true}',
      broken: { reason: expect.stringContaining('Regular Staff itself failed here.') },
    });
  }
});

// Risk: a script runs after the User stopped it, or after its owner went away.
test('a script runs only while the User and the state of its owner allow it', async () => {
  const h = home();
  const script = `export default async ({memory, read, wake}) => {
    await read('mail', 'list');
    await wake('Something');
    return { count: (memory.count ?? 0) + 1 };
  };`;
  await h.start(script);
  // The User turns it off during a look. The result of that look does not count.
  h.service.answer = async () => {
    h.turn(false, OWNER_CALLER);
    return NEWS([]);
  };
  await h.run();
  expect(h.notes()).toEqual([]);
  expect(h.show()).toMatchObject({ on: false, off_by: 'owner', memory: '{}' });
  expect(() => h.turn(true)).toThrow('Only the User or The Boss can turn it on again');
  h.service.answer = NO_NEWS;
  // The same name with other capitals or spaces is the same script.
  for (const name of ['news', 'News', 'ne ws', 'ne\u200bws']) {
    h.save(script, name);
    expect(await h.try_it(name)).toMatchObject({ state: 'passed' });
    expect(() => h.turn(true, h.manager, name)).toThrow(
      'Only the User or The Boss can turn it on again',
    );
  }
  const seen = h.database.read((sql) => watches.list(sql, OWNER_CALLER)).groups;
  expect(seen.flatMap(({ scripts }) => scripts)).toMatchObject([{ name: 'news', off_by: 'owner' }]);
  // The Boss finds the script by its ID and ends the pause. Its own pause leaves the Manager free.
  const by_the_boss = (on: boolean) =>
    h.database.write((tx) => watches.switch_script(tx, CHIEF, h.show().id, on, h.clock.nowUnix()));
  by_the_boss(true);
  by_the_boss(false);
  expect(h.show()).toMatchObject({ on: false, off_by: 'chief' });
  h.turn(true);
  h.service.answer = async () => {
    h.turn(false, OWNER_CALLER);
    h.turn(true, OWNER_CALLER);
    return NEWS([]);
  };
  await h.run();
  expect(h.notes()).toEqual([]);
  expect(h.show().memory).toBe('{}');
  h.service.answer = NO_NEWS;
  h.turn(false);
  h.turn(true);
  await h.run();
  expect(h.notes()).toHaveLength(1);

  // A changed text waits for its test, and the old one goes on.
  h.save(script.replace('Something', 'Something else'));
  await h.run(START + 60);
  expect(h.notes().at(-1)!.summary).toContain('Something');
  expect(h.notes().at(-1)!.summary).not.toContain('else');

  // A Worker has scripts of its own. They stand under its Manager and cannot start a Ticket.
  const ticket = create(h.database, { manager_id: h.manager.id });
  const worker: Principal = { kind: 'ticket', id: ticket.id };
  h.save(
    `export default async ({start_ticket}) => { await start_ticket({title: 'No'}); };`,
    'own',
    worker,
  );
  expect(await h.try_it('own', worker)).toMatchObject({
    fault: { message: expect.stringContaining('Only a script of a Manager') },
  });
  await h.start(script, 'own', worker);
  const listed = h.database.read((sql) => watches.list(sql, OWNER_CALLER));
  expect(listed.groups).toHaveLength(1);
  expect(listed.groups[0]!.scripts.map(({ name, ticket }) => [name, ticket?.id])).toEqual([
    ['news', undefined],
    ['own', ticket.id],
  ]);
  expect(listed.reads).toEqual([
    { service: 'mail', name: 'Mail', scripts: 2, per_minute: 2, per_hour: 120 },
  ]);
  expect(h.database.read((sql) => watches.list(sql, worker)).groups[0]!.scripts).toHaveLength(1);

  const before = h.service.calls.length;
  h.database.write((tx) => {
    set_manager_settled(tx, h.manager.id, {
      settled: true,
      principal: OWNER_CALLER,
      clock: h.clock,
    });
    tx.run("UPDATE tickets SET stage='done' WHERE id=?", [ticket.id]);
  });
  await h.run(START + 600);
  expect(h.service.calls).toHaveLength(before);
  h.database.write((tx) => {
    delete_ticket_records(tx, ticket.id, { now: START });
  });
  const names = () => h.database.read((sql) => sql.all('SELECT name FROM watch_scripts'));
  expect(names()).toEqual([{ name: 'news' }]);

  // A pause of the User stays until the User ends it.
  const remove = (actor: Principal, named: string) =>
    h.database.write((tx) => {
      watches.remove(tx, actor, named);
    });
  await h.start(script, 'second');
  h.turn(false, OWNER_CALLER, 'second');
  expect(() => remove(h.manager, 'second')).toThrow('Only the User');
  remove(OWNER_CALLER, h.show('second').id);
  h.database.write((tx) => {
    set_manager_settled(tx, h.manager.id, {
      settled: false,
      principal: OWNER_CALLER,
      clock: h.clock,
    });
  });
  const notes = h.notes().length;
  const { id } = h.show();
  const looks = h.service.calls.length;
  h.service.answer = async () => {
    remove(OWNER_CALLER, id);
    return NEWS([]);
  };
  await h.run(START + 1200);
  expect(h.service.calls).toHaveLength(looks + 1);
  expect(h.notes()).toHaveLength(notes);
  expect(names()).toEqual([]);

  const wait = create(h.database, {
    manager_id: h.manager.id,
    title: 'Book cover',
    deadline: '2026-10-14',
  });
  const other = create(h.database, { manager_id: CHIEF.id, title: 'Other' });
  create(h.database, { manager_id: h.manager.id, title: 'User review', settle_kickoff: false });
  const backlog = create(h.database, { manager_id: h.manager.id, title: 'Backlog' });
  h.database.write((tx) => {
    tx.run('UPDATE tickets SET is_backlogged=1 WHERE id=?', [backlog.id]);
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('cover','test','.', 'free',?)",
      [START - 7200],
    );
    tx.run("UPDATE tickets SET conversation_id='cover',recap='Waiting on photos' WHERE id=?", [
      wait.id,
    ]);
    tx.run("INSERT INTO conversation_events VALUES('cover',1,'tool_call_finished',?,?)", [
      JSON.stringify({ text: 'hidden tool data' }),
      START - 3600,
    ]);
  });
  const sweep = (actor = h.manager, at = START) =>
    h.database.read((sql) => idle_agents(sql, actor, 60, at));
  const first = sweep();
  expect(first.map((r) => r.id)).toEqual([wait.id]);
  expect(sweep(h.manager, START + 60)).toEqual(first);
  expect(sweep(CHIEF, START + 7200).map((r) => r.id)).toEqual(
    expect.arrayContaining([wait.id, other.id, h.manager.id]),
  );
  h.database.write((tx) =>
    tx.run("INSERT INTO conversation_events VALUES('cover',2,'prompt',?,?)", [
      JSON.stringify({ sender: { kind: 'owner', id: 'owner' }, text: 'The photos arrived.' }),
      START,
    ]),
  );
  const changed = sweep()[0]!;
  expect(changed.key).not.toEqual(first[0]!.key);
  expect(changed.evidence).toContain('The photos arrived.');
  expect(JSON.stringify(changed)).not.toContain('hidden tool data');
  const late = sweep(h.manager, START + 86400)[0]!;
  expect(late.overdue).toBe(true);
  expect(late.key).not.toEqual(changed.key);
  const read_idle =
    'export default async ({idle_agents}) => ({rows:await idle_agents({minutes:60})});';
  h.save(read_idle);
  expect(await h.try_it()).toMatchObject({
    state: 'passed',
    would: { memory: expect.stringContaining(changed.key) },
  });
  // The guide itself can run. A trial has no effect, and the same wait costs no second call.
  const odd = create(h.database, { manager_id: h.manager.id, title: 'Odd answer' });
  const before_sweep = h.notes().length;
  await h.start(IDLE_SWEEP.replace('ACCOUNT_ID', 'sample'), 'idle');
  expect(h.notes()).toHaveLength(before_sweep);
  await h.run();
  expect(h.notes()).toHaveLength(before_sweep + 1);
  expect(h.notes().at(-1)?.summary).toContain('The photos arrived.');
  expect(h.notes().at(-1)?.summary).toContain('Odd answer: judgment failed');
  expect(h.show('idle').usage?.calls).toBe(2);
  await h.run(h.clock.nowUnix() + 60);
  expect(h.show('idle').usage?.calls).toBe(0);
  expect(h.notes()).toHaveLength(before_sweep + 1);
  h.turn(false, h.manager, 'idle');
  h.database.write((tx) => tx.run('UPDATE tickets SET is_backlogged=1 WHERE id=?', [odd.id]));
  const worker_actor: Principal = { kind: 'ticket', id: wait.id };
  const sweep_script = h.save(read_idle, 'sweep', worker_actor);
  expect(await h.try_it('sweep', worker_actor)).toMatchObject({
    state: 'failed',
    fault: { code: 'needs_answer' },
  });
  h.database.write((tx) => {
    const approval = waiting_commands(tx).find((c) => c.owner_id === sweep_script.id)!;
    expect(
      settle_command(tx, approval.approval_id, 'allowed', {
        by_user: true,
        now: h.clock.nowUnix(),
      }),
    ).toBe(true);
  });
  expect(await h.try_it('sweep', worker_actor)).toMatchObject({
    state: 'failed',
    fault: { code: 'not_allowed' },
  });
  h.database.write((tx) =>
    tx.run("INSERT INTO conversation_background_tasks VALUES('cover','task','Working')"),
  );
  expect(sweep()).toEqual([]);
});

test('the reads of a service add up over its scripts', () => {
  const reads = (count: number) => ({ a: { service: 'mail', name: 'Mail', count } });
  expect(
    service_reads([
      { every_seconds: 300, reads: reads(1) },
      { every_seconds: 7200, reads: reads(2) },
    ]),
  ).toEqual([{ service: 'mail', name: 'Mail', scripts: 2, per_minute: 3, per_hour: 14 }]);
});

test('a hired script waits for the User and the selected job before its first test', async () => {
  const h = home();
  const manager = h.manager.id;
  const source =
    "export default async ({service_of, read}) => { await read('Inbox', service_of('Inbox')); return {}; }";
  h.database.write((tx) => {
    record_added_package(tx, manager, 'sample');
    install_setup(
      tx,
      manager,
      {
        connections: [
          { name: 'Inbox', purpose: 'Read messages', services: ['mail'], optional: false },
        ],
        scripts: [
          {
            name: 'news',
            description: 'New mail',
            source,
            schedule: { every_minutes: 1 },
            reads: [{ connection: 'Inbox', services: ['mail'] }],
          },
        ],
      },
      {},
      START,
    );
  });
  await expect(h.try_it()).rejects.toThrow(/User/);
  expect(() => h.turn(true)).toThrow(/User/);
  expect(h.turn(true, OWNER_CALLER)).toMatchObject({ on: true, hired: { state: 'waiting' } });
  await h.run();
  expect(h.service.calls).toHaveLength(0);
  h.database.write((tx) => {
    tx.run(
      "INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at) VALUES('mail','mail','Mail','mail','oauth','none','active',1,1)",
    );
    change_setup(tx, manager, { job: 'Inbox', account: 'mail' }, START);
  });
  expect(h.show().hired?.state).toBe('testing');
  await h.run();
  expect(h.show()).toMatchObject({ on: true, test: { state: 'passed' }, hired: { state: 'on' } });
  expect(h.service.calls[0]?.request).toMatchObject({ tool: 'mail' });
  h.database.write((tx) =>
    tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id='mail'"),
  );
  await h.run(START + 60);
  expect(h.show().hired?.state).toBe('waiting');
  h.turn(false, OWNER_CALLER);
  h.database.write((tx) =>
    tx.run("UPDATE connection_accounts SET state='active' WHERE account_id='mail'"),
  );
  await h.run(START + 120);
  expect(h.service.calls).toHaveLength(1);
  h.save("export default async () => { throw new Error('test failure'); }");
  h.turn(true, OWNER_CALLER);
  await h.run();
  expect(h.show()).toMatchObject({ on: false, hired: { state: 'failed' } });
  expect(h.notes().at(-1)?.summary).toContain('Repair');
});
