/** What Regular Staff runs for an agent: the command of a stage, a watch script and a chart script. */
import { existsSync } from 'node:fs';
import { expect, onTestFinished, test, vi } from 'vitest';
import { monotonic_seconds } from '../../lifecycle/configuration.ts';
import { run_due } from '../../schedules/clock.ts';
import { SourceDispatcher } from '../../measure_sources/dispatcher.ts';
import { Runtime } from '../../measure_sources/runtime/supervisor.ts';
import type { ConnectionCardRowBody } from '../../shared/conversationView.ts';
import { WatchRunner } from '../../watches/runner.ts';
import { open_world, type Actor, type World } from './driver.ts';

const command = (text: string, secret_names: string[] = []) => ({
  text,
  time_limit_seconds: 600,
  secret_names,
  safe_to_rerun: false,
});
const checks = (text: string, secret_names?: string[]) => ({
  id: 'needs_checks',
  label: 'Checks',
  before: 'done',
  ownership_mode: 'command',
  command: command(text, secret_names),
  reviewer: null,
});
const stage = (name: string, last = false) => ({
  id: last ? 'done' : `needs_${name}`,
  label: name,
  gating_field: last ? null : name,
  is_terminal: last,
  ownership_mode: last ? null : 'worker',
  instructions: '',
});
const WORKFLOW = {
  label: 'Work',
  guidance: '',
  stages: [stage('brief'), stage('work'), stage('done', true)],
  fields: [
    { id: 'brief', label: 'Brief' },
    { id: 'work', label: 'Work' },
  ],
};
const ok = async (answer: ReturnType<Actor['request']>) => {
  const { status, body } = await answer;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};
const cards = (world: World): ConnectionCardRowBody[] =>
  world
    .services()
    .database.read((sql) =>
      sql
        .all<{ body: string }>('SELECT body FROM connection_cards ORDER BY created_at,rowid')
        .map(({ body }) => JSON.parse(body) as ConnectionCardRowBody),
    );
const waiting = (world: World) => cards(world).filter(({ state }) => state === 'pending');
/** The one card that waits. The home makes it a moment after the agent wrote the command. */
async function question(world: World): Promise<ConnectionCardRowBody> {
  return await vi.waitFor(
    () => {
      const [card, ...others] = waiting(world);
      expect(card).toBeDefined();
      expect(others).toEqual([]);
      return card!;
    },
    { timeout: 5_000 },
  );
}
const answer = async (world: World, { card_id }: ConnectionCardRowBody, answer: string) =>
  await ok(world.owner.request('POST', `/connections/cards/${card_id}/answer`, { answer }));
const access = async (world: World, codex: 'full_access' | 'approve_for_me') =>
  await ok(world.owner.request('PUT', '/agent-access', { programs: { codex } }));
const dangerous_mode = async (world: World, enabled: boolean) =>
  await ok(world.owner.request('PUT', '/dangerous-mode', { enabled }));

test('a new or changed command asks once', { timeout: 90_000 }, async () => {
  const world = await open_world();
  const id = await world.create_manager();
  const manager = world.manager(id);
  await world.settle();
  await access(world, 'approve_for_me');
  const at_work = async (add: object, by: Actor = manager) => {
    const ticket = await world.create({
      supervisor: { manager: id },
      ceiling: 'needs_work',
      holder: { manager: id },
      workflow: WORKFLOW,
    });
    await world.settle();
    await ok(by.edit(ticket, { add_stages: [add] }));
    return ticket;
  };
  const finish_work = async (ticket: string) => {
    await world.work(ticket, 'The work.');
    await world.settle();
    await ok(manager.approve(ticket, { ceiling: 'none', holder: null }));
    await world.settle();
  };
  const runs = (ticket: string) => world.command_runs.filter((run) => run.ticket_id === ticket);

  // The command of a stage. The work before it goes on.
  const ticket = await at_work(checks('npm test'));
  await finish_work(ticket);
  const asked = await question(world);
  expect(asked.words).toMatchObject({
    title: 'Let Regular Staff run the command “Checks”',
    line: 'If the command changes, it asks again. A yes also counts in later Tickets of this agent.',
    detail: 'It runs with full access.',
  });
  expect(asked.card).toMatchObject({ text: 'npm test', runs: 'command' });
  expect(runs(ticket)).toEqual([]);
  expect(
    (await world.owner.request('GET', `/command-approvals/tickets/${ticket}`)).body.card.card_id,
  ).toBe(asked.card_id);
  // Only the User can answer, not an agent.
  for (const agent of [manager, world.worker(ticket)])
    expect(
      (
        await agent.request('POST', `/connections/cards/${asked.card_id}/answer`, {
          answer: 'allow_command',
        })
      ).status,
    ).not.toBe(200);
  await answer(world, asked, 'allow_command');
  await world.settle();
  expect(runs(ticket)).toMatchObject([{ command_text: 'npm test' }]);
  world.end_command(ticket, { exit_status: 1 });
  await world.settle();
  await ok(manager.rerun(ticket));
  await world.settle();
  expect(runs(ticket)).toHaveLength(2);
  expect(waiting(world)).toEqual([]);

  // "No" stops the stage, and the supervisor hears it. A new key counts as a change.
  const refused = await at_work(checks('npm test', ['deploy']));
  await answer(world, await question(world), 'decline');
  world.take();
  await finish_work(refused);
  expect(runs(refused)).toEqual([]);
  expect(await world.ticket(refused)).toMatchObject({
    stage: 'needs_checks',
    ticket_status: 'errored',
  });
  expect(world.take().map(({ to, text }) => ({ to, text }))).toContainEqual({
    to: `manager:${id}`,
    text: expect.stringContaining('the User did not allow this command'),
  });
  await ok(manager.rerun(refused));
  await world.settle();
  const again = await question(world);
  expect(again.words.detail).toBe('It runs with full access. Its saved keys: deploy.');
  expect(runs(refused)).toEqual([]);

  // Dangerous mode answers what waits, and leaves nothing allowed behind.
  await dangerous_mode(world, true);
  await vi.waitFor(() => expect(waiting(world)).toEqual([]), { timeout: 5_000 });
  expect(cards(world).at(-1)).toMatchObject({ state: 'allowed_by_dangerous_mode' });
  await world.settle();
  expect(runs(refused)).toHaveLength(1);
  await dangerous_mode(world, false);
  world.end_command(refused, { exit_status: 1 });
  await world.settle();
  await ok(manager.rerun(refused));
  await world.settle();
  expect(runs(refused)).toHaveLength(1);
  await answer(world, await question(world), 'decline');

  // With a program that does not ask, nothing asks either. A person never gets a question.
  await access(world, 'full_access');
  const trusted = await at_work(checks('npm run all'));
  await finish_work(trusted);
  expect(runs(trusted)).toHaveLength(1);
  await access(world, 'approve_for_me');
  const services = world.services();
  const by_a_person = await at_work(checks('npm run mine'), world.owner);
  await finish_work(by_a_person);
  expect(runs(by_a_person)).toHaveLength(1);

  // A save by the User that changes something else is no answer to a question that waits.
  const unseen = await at_work(checks('npm run unseen'));
  const its_question = await question(world);
  await ok(
    world.owner.edit(unseen, { add_stages: [{ ...checks('npm run own'), id: 'needs_own' }] }),
  );
  await finish_work(unseen);
  expect((await question(world)).card_id).toBe(its_question.card_id);
  expect(runs(unseen)).toEqual([]);
  await answer(world, its_question, 'decline');
  await world.settle();

  // Each run of a schedule makes a new Ticket. The same command of the same agent asks once. A "No"
  // counts only for its own Ticket.
  const daily = {
    ...WORKFLOW,
    stages: [
      stage('brief'),
      { ...stage('work'), ownership_mode: 'command', command: command('npm run daily') },
      stage('done', true),
    ],
  };
  await ok(
    manager.request('POST', '/schedules/daily', {
      ticket: {
        title: 'Daily',
        brief: 'Agreed.',
        worker_type: 'coding',
        workflow: daily,
        ceiling: 'needs_work',
      },
      zone: 'UTC',
      times: ['10:00'],
      daily: true,
    }),
  );
  const next_day = async () => {
    world.advance(86_400);
    services.database.write((tx) => {
      const { id } = tx.get<{ id: string }>('SELECT id FROM manager_schedules')!;
      run_due(tx, id, services.clock.nowUnix());
    });
    await world.settle();
    const { last_ticket_id } = services.database.read((sql) =>
      sql.get<{ last_ticket_id: string }>('SELECT last_ticket_id FROM manager_schedules')!,
    );
    return last_ticket_id;
  };
  const first_day = await next_day();
  expect(runs(first_day)).toEqual([]);
  await answer(world, await question(world), 'allow_command');
  await world.settle();
  expect(runs(first_day)).toHaveLength(1);
  services.database.write((tx) =>
    tx.run("UPDATE tickets SET stage='done' WHERE id=?", [first_day]),
  );
  const second_day = await next_day();
  expect(second_day).not.toBe(first_day);
  expect(runs(second_day)).toHaveLength(1);
  expect(waiting(world)).toEqual([]);

  // The command of a Worker type asks once, not again in each of its Tickets.
  const type = await ok(world.owner.request('GET', '/worker-types/coding'));
  const of_the_type = {
    ...stage('checks'),
    ownership_mode: 'command',
    command: command('npm run type'),
  };
  const fields = [...type.fields, { id: 'checks', label: 'Checks' }];
  const stages = [...type.stages.slice(0, -1), of_the_type, type.stages.at(-1)];
  await ok(
    manager.request('POST', '/worker-types', { ...type, stages, fields, edited_from: type }),
  );
  const of_type = await question(world);
  expect(of_type.words.line).not.toContain('later Tickets');
  await answer(world, of_type, 'allow_command');
  await ok(
    manager.request('POST', '/tickets', { title: 'Of the type', brief: '', worker_type: 'coding' }),
  );
  expect(
    services.database.read((sql) =>
      sql.all("SELECT name FROM command_approvals WHERE state='waiting'"),
    ),
  ).toEqual([]);
  const asked_so_far = cards(world).length;

  // A watch script and a chart script. Each leaves a file, so a run without an answer shows.
  const context = { ...services, assert_database_owned() {} } as never;
  const watches = new WatchRunner(context);
  const charts = new SourceDispatcher({ context, runtime: new Runtime() });
  onTestFinished(async () => {
    const stop = { deadline: monotonic_seconds() + 5 };
    watches.stop(stop);
    await watches.settled();
    await charts.stop(stop);
  });
  const mark = (name: string) => `${services.config.db_path}.${name}`;
  const script = (name: string, value = '{}') =>
    `import { writeFileSync } from 'node:fs';
     export default async () => { writeFileSync(${JSON.stringify(mark(name))}, 'ran'); return ${value}; };`;
  const look = async () => {
    await ok(manager.request('POST', '/watches/news/test', {}));
    watches.poll(services.database, services.clock);
    await watches.settled();
    return (await ok(manager.request('GET', '/watches/news'))).test;
  };
  let revision = await ok(
    manager.request('POST', '/measure-sources', {
      name: 'Sales',
      project_id: 'project_other',
      account: 'demo',
      responsible: { kind: 'manager', id },
    }),
  );
  const source = `/measure-sources/${revision.id}`;
  const collect = async () => {
    const run = await ok(
      manager.request('POST', `${source}/runs`, {
        mode: 'test',
        history: null,
        expected_script_revision: revision.active_script.revision,
      }),
    );
    charts.poll_once();
    await charts.settled();
    return (await ok(manager.request('GET', `/measure-source-runs/${run.id}`))).run;
  };
  const write_watch = (name: string) =>
    ok(manager.request('POST', '/watches/news', { text: script(name), every_minutes: 5 }));
  const write_chart = async (name: string) => {
    revision = await ok(
      manager.request('PUT', `${source}/script`, {
        expected_revision: revision.source_revision,
        text: script(name),
      }),
    );
  };
  for (const { runs, title, write, run, passed } of [
    {
      runs: 'watch',
      title: 'Let Regular Staff run the script “news”',
      write: write_watch,
      run: look,
      passed: { state: 'passed' },
    },
    {
      runs: 'chart',
      title: 'Let Regular Staff run the script “Sales”',
      write: write_chart,
      run: collect,
      passed: { status: 'succeeded' },
    },
  ]) {
    for (const version of ['new', 'changed']) {
      const name = `${runs}-${version}`;
      await write(name);
      expect(JSON.stringify(await run())).toContain('The User must allow this script first.');
      expect(existsSync(mark(name)), name).toBe(false);
      const asked = await question(world);
      expect(asked.words.title).toBe(title);
      await answer(world, asked, 'allow_command');
      expect(await run()).toMatchObject(passed);
      expect(await run()).toMatchObject(passed);
      expect(existsSync(mark(name)), name).toBe(true);
    }
    const name = `${runs}-refused`;
    await write(name);
    await answer(world, await question(world), 'decline');
    expect(JSON.stringify(await run())).toContain('The User did not allow this script.');
    expect(existsSync(mark(name)), name).toBe(false);
  }
  expect(cards(world)).toHaveLength(asked_so_far + 6);
});
