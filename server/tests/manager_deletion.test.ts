import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { registerArea } from '../core/authority/register.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import {
  create_manager,
  preview_manager_deletion,
  read_manager,
  restore_manager,
} from '../managers/data.ts';
import { routes } from '../managers/routes.ts';
import { archive_manager, delete_manager, run_manager_retirement } from '../managers/service.ts';
import { quarantine_manager_files, settle_quarantined_manager_files } from '../files/lifecycle.ts';
import {
  BackgroundTaskEnded,
  BackgroundTaskStarted,
  TurnEnded,
  type BackendEventValue,
  type TurnToken,
} from '../conversation/backends/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { scripted_instance_controls } from '../drivers/testing/registry.ts';
import { run_due } from '../schedules/clock.ts';
import { save as save_schedule, schedule } from '../schedules/data.ts';
import { busy_workspace_tickets } from '../ticket_workspaces/data.ts';
import { restart_worker } from '../tickets/worker_restart.ts';
import { delete_ticket } from '../tickets/deletion.ts';
import { is_blocked } from '../tickets/data/blocks.ts';
import { load_ticket_for_write } from '../tickets/data/index.ts';
import { send_message } from '../message_delivery/service.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { Mover } from '../needs/mover.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { setup } from './conversation_core_fixture.ts';
import { advance, create, edit, now, propose, read, worker } from './ticket_fixture.ts';

const limits = vi.hoisted(() => ({ wait: 10 }));
vi.mock('../runtime/configuration.ts', () => ({
  get FORCED_STOP_WAIT_SECONDS() {
    return limits.wait;
  },
}));

const clock = new TestClock(new Date(now * 1000).toISOString());
const time = () => now + 5;
let running: ReturnType<typeof setup> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  limits.wait = 10;
  await running?.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  running = undefined;
});
function home() {
  const f = setup({ binds_session_cursor: true });
  running = f;
  const db = f.database;
  configure_conversation_start(db, { db_path: f.database_path, workspace_root: '/synthetic' });
  db.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-primary',NULL)",
    ),
  );
  const manager = (title: string) =>
    db.write((tx) => create_manager(tx, { title, project_id: 'project_vylo', clock })).id;
  const garden = manager('Garden');
  const files = join(dirname(f.database_path), 'files');
  const folder = join(files, 'managers', garden);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'notes.md'), 'notes');
  return {
    f,
    db,
    garden,
    orchard: manager('Orchard'),
    folder,
    quarantine: join(files, '.manager-quarantine'),
    say: (to: Principal, text = 'Start.', mode?: 'queue') =>
      send_message(f.core, db, clock, { principal: OWNER, conversationId: null }, to, text, mode),
    preview: () => db.read((sql) => preview_manager_deletion(sql, garden)),
    remove: (confirmation?: string) =>
      delete_manager(f.core, db, garden, f.database_path, {
        principal: OWNER,
        now: time,
        tickets: { kind: 'delete', confirmation },
      }),
  };
}
const ids = (db: Database, table: 'tickets' | 'managers' | 'ticket_workspace_deletions') =>
  db.read((sql) =>
    sql
      .all<{
        id: string;
      }>(
        `SELECT ${table === 'ticket_workspace_deletions' ? 'ticket_id' : 'id'} AS id FROM ${table}`,
      )
      .map((row) => row.id)
      .filter((id) => id !== 'chief')
      .sort(),
  );

// Distinct risk: a delete takes a Ticket that the User did not agree to, or starts work that is
// about to go. No other test changes a Manager's Tickets while its delete waits for a Worker.
test('a Manager delete removes the agreed Tickets in one write, and nothing else', async () => {
  const { f, db, garden, orchard, folder, say, preview, remove } = home();
  const damage = (id: string) =>
    db.write((tx) =>
      tx.run(
        "UPDATE tickets SET field_values='{}',integrity_error_reason='unreadable' WHERE id=?",
        [id],
      ),
    );
  const ticket = (title: string, manager_id = garden) => create(db, { title, manager_id });
  const [busy, damaged, blocker, leaves] = ['Busy', 'Damaged', 'Blocker', 'Leaves'].map(
    (title) => ticket(title).id,
  );
  const waits = create(db, {
    title: 'Waits',
    manager_id: garden,
    blocked_by_ticket_ids: [blocker],
  }).id;
  const outside = create(db, {
    title: 'Outside',
    manager_id: orchard,
    blocked_by_ticket_ids: [blocker],
  }).id;
  const moves_in = ticket('Moves in', orchard);
  const workers: string[] = [];
  for (const id of [busy, damaged, waits]) workers.push((await say(worker(id))).conversation_id!);
  damage(damaged);
  // Old data: this Manager reviews a Ticket of another holder, now and at a later Stage.
  const reviewed = edit(db, ticket('Reviewed', orchard), {
    ceiling: 'needs_what_changes',
    ceiling_holder: { kind: 'manager', id: orchard },
  });
  propose(db, reviewed, 'Plan.');
  db.write((tx) =>
    tx.run(
      'UPDATE tickets SET ceiling_holder=replace(ceiling_holder,?,?),stage_reviewers=replace(stage_reviewers,?,?) WHERE id=?',
      [orchard, garden, orchard, garden, reviewed.id],
    ),
  );

  // This Manager moved, and its home still waits here for the new machine.
  const moving_home = join(dirname(f.database_path), 'moving-homes', garden);
  mkdirSync(moving_home, { recursive: true });
  writeFileSync(join(moving_home, 'a'.repeat(64)), 'KEY=fictional');

  // The agreement holds while its facts hold. A recap and a turn that ends are not its facts.
  const agreed = preview();
  expect(agreed).toMatchObject({ title: 'Garden', open: 5, done: 0 });
  expect(agreed.blocks.map((block) => block.id)).toEqual([outside]);
  edit(db, read(db, busy), { recap: 'Dug the first bed.' });
  await f.core.interrupt(workers[2]!);
  expect(preview().confirmation).toBe(agreed.confirmation);
  const extra = ticket('Extra').id;
  // The route must hand the agreement on. A delete without one removes what it finds.
  const app = Fastify();
  installCompatibility(app);
  const services = {
    database: db,
    clock,
    config: loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: f.database_path,
    }),
    conversationSystem: f.core,
  };
  registerArea(app, { prefix: '/api', routes }, services);
  const refused = await app.inject({
    method: 'DELETE',
    url: `/api/managers/${garden}?delete_tickets=true&confirmation=${agreed.confirmation}`,
  });
  await app.close();
  expect(refused.json().error).toMatchObject({
    code: 'revision_conflict',
    message:
      "The Manager's Workers changed, so nothing was deleted. Check the new numbers and try again.",
  });
  expect(await f.core.is_running(workers[0]!)).toBe(true);
  await delete_ticket(
    { database: db, conversations: f.core, principal: OWNER, id: extra },
    null,
    time,
  );
  expect(preview().confirmation).toBe(agreed.confirmation);
  const other_block = create(db, {
    title: 'Named too',
    manager_id: orchard,
    blocked_by_ticket_ids: [busy],
  }).id;
  expect(preview().confirmation).not.toBe(agreed.confirmation);

  // Two schedules fire while the Workers stop. A restart waits for a machine that is away.
  const holder: Principal = { kind: 'manager', id: garden };
  const rule = { once: '2026-07-04', zone: 'UTC', times: ['12:01'] };
  const due = db.write((tx) => {
    save_schedule(tx, holder, 'Look', { ...rule, note: 'Look at the beds.' }, now, false);
    const planned = { title: 'Planned', worker_type: 'coding' };
    return save_schedule(tx, holder, 'Plan', { ...rule, ticket: planned }, now, false).next_at!;
  });
  let machine_is_back = () => {};
  vi.spyOn(f.core, 'kill_for_restart').mockImplementationOnce(async (_id, _ticket, finish) => {
    await new Promise<void>((resolve) => (machine_is_back = resolve));
    await finish(null);
  });
  const restart = expect(
    restart_worker(f.core, db, OWNER, waits, { now: time }),
  ).rejects.toMatchObject({ code: 'not_found' });
  await vi.waitFor(() => expect(f.core.kill_for_restart).toHaveBeenCalled());
  await say(worker(busy), 'And then this.', 'queue');

  // Change things during the stops. The first Worker hangs, so its stop has no answer.
  const stop = f.core.force_stop.bind(f.core);
  const hangs = f.core.conversations.get(workers[0]!)!;
  await f.core.take_backend_event(
    hangs.running_turn!.token,
    new BackgroundTaskStarted({ task_id: 'dig', task_description: 'Dig' }),
  );
  let late = '';
  let freed = false;
  let answer_late_stop = () => {};
  const answers: Record<string, string> = {};
  const ask = (name: string, question: () => Promise<unknown>) =>
    question().then(
      () => (answers[name] = 'done'),
      (error: Error) => (answers[name] = error.message),
    );
  const asked: Promise<unknown>[] = [];
  const stops = vi.spyOn(f.core, 'force_stop').mockImplementation(async (id, origin) => {
    if (late === '') {
      late = ticket('Late').id;
      edit(db, moves_in, { manager_id: garden });
      edit(db, read(db, leaves), { manager_id: orchard });
      for (const name of ['Look', 'Plan'])
        db.write((tx) => run_due(tx, schedule(tx, holder, name).id, due));
      // The routes ask these under the same lock.
      asked.push(
        ask('restore', () =>
          run_manager_retirement(garden, async () =>
            db.write((tx) => restore_manager(tx, garden, { principal: OWNER, now: time() })),
          ),
        ),
        ask('preview', () => run_manager_retirement(garden, async () => preview())),
        ask('second delete', () => remove()),
      );
      await expect(say(worker(busy), 'One more thing.')).rejects.toThrow('deletion');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(answers).toEqual({});
    }
    freed ||= !db.read((sql) => is_blocked(sql, waits));
    expect(existsSync(folder)).toBe(true);
    expect(ids(db, 'ticket_workspace_deletions')).toEqual([extra]);
    if (id === workers[0]) await new Promise<void>((resolve) => (answer_late_stop = resolve));
    return stop(id, origin);
  });
  limits.wait = 1;
  const result = await remove(preview().confirmation);
  await Promise.all(asked);

  expect(freed).toBe(false);
  expect(stops.mock.calls.map(([id]) => id).sort()).toEqual([...workers].sort());
  expect(await f.core.is_running(workers[1]!)).toBe(false);
  expect(result.deleted_ticket_ids.sort()).toEqual([busy, damaged, blocker, waits].sort());
  const planned = result.moved_ticket_ids.find((id) => read(db, id).title === 'Planned')!;
  expect(result.moved_ticket_ids.sort()).toEqual([late, moves_in.id, planned].sort());
  const remain = [late, moves_in.id, planned, leaves, outside, reviewed.id, other_block].sort();
  expect(ids(db, 'tickets')).toEqual(remain);
  expect(db.read((sql) => sql.all('SELECT * FROM manager_schedules'))).toEqual([]);
  for (const id of [late, moves_in.id, planned]) expect(read(db, id).manager_id).toBe('chief');
  expect(read(db, leaves).manager_id).toBe(orchard);
  // Its review went to its own supervisor, and it still loads.
  expect(db.read((sql) => load_ticket_for_write(sql, reviewed.id))).toMatchObject({
    ceiling_holder: { kind: 'manager', id: orchard },
    pending_proposal: { body: 'Plan.' },
  });
  expect(ids(db, 'managers')).toEqual([orchard]);
  expect(existsSync(moving_home)).toBe(false);
  expect(existsSync(folder)).toBe(false);
  expect(answers).toEqual({
    restore: 'manager not found',
    preview: 'manager not found',
    'second delete': 'manager not found',
  });
  expect(stops).toHaveBeenCalledTimes(workers.length);

  // The Worker that hangs says more, and its stop comes late. Nothing starts and nothing is back.
  const nothing_is_back = async (core: typeof f.core) => {
    expect(ids(db, 'tickets')).toEqual(remain);
    expect(ids(db, 'managers')).toEqual([orchard]);
    expect(existsSync(folder)).toBe(false);
    for (const id of workers) {
      expect(await core.is_running(id)).toBe(false);
      expect(await core.held_prompts(id)).toEqual([]);
      await expect(
        core.send(id, text_message_content('Go on.'), {
          sender_label: 'Owner',
          sender_message_id: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: expect.stringMatching(/not_found|retry_later/) });
    }
  };
  const { token } = hangs.running_turn!;
  await f.core.take_backend_event(token, new TurnEnded({ ending: 'completed' }));
  const task_ended = new BackgroundTaskEnded({ task_id: 'dig', task_status: 'completed' });
  await f.core.take_backend_event(null, task_ended, {
    conversation_id: hangs.record.conversation_id,
  });
  answer_late_stop();
  machine_is_back();
  await restart;
  await vi.waitFor(async () => expect(hangs.child === null).toBe(true));
  await f.core.wait_until_quiescent();
  await nothing_is_back(f.core);
  // The machine removes the folder of a deleted Ticket only when nothing of it runs.
  expect(db.read((sql) => busy_workspace_tickets(sql)).has(busy)).toBe(false);

  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  running = setup({ restart_of: db });
  await running.core.tell_agents_of_background_tasks_lost_at_restart();
  await running.core.wait_until_quiescent();
  await nothing_is_back(running.core);
}, 20_000);

// Distinct risk: a delete that cannot finish loses work, or leaves its Tickets or its Manager
// closed. The other delete tests all reach the end, or refuse before the first stop. Nothing else
// reads the quarantine at startup.
test('a Manager delete that stops in the middle removes nothing, and the work goes on', async () => {
  const { f, db, garden, folder, quarantine, say, remove } = home();
  const mover = new Mover({
    database: db,
    clock,
    conversation_system: f.core,
    assert_database_owned() {},
    workspace_context: { db_path: f.database_path, workspace_root: '/synthetic' },
    steps: {
      connect_database: () => db,
      conversation_system: f.core,
      worker_type_registry: configured_worker_type_registry(),
      now: time,
    },
  });
  const holder: Principal = { kind: 'manager', id: garden };
  await say(holder, 'Hello.');
  const [beds, seeds, paths] = ['Beds', 'Seeds', 'Paths'].map(
    (title) => create(db, { title, manager_id: garden }).id,
  );
  // Paths has a queued step. Its Worker did not start yet.
  await say(worker(beds));
  await say(worker(seeds));
  const before = { tickets: ids(db, 'tickets'), managers: ids(db, 'managers') };
  const nothing_gone = () => {
    expect({ tickets: ids(db, 'tickets'), managers: ids(db, 'managers') }).toEqual(before);
    expect(ids(db, 'ticket_workspace_deletions')).toEqual([]);
    expect(readFileSync(join(folder, 'notes.md'), 'utf8')).toBe('notes');
    expect(existsSync(quarantine) ? readdirSync(quarantine) : []).toEqual([]);
  };
  const poll = async () => {
    await mover.poll_once();
    await mover.drain();
  };

  // The last write fails after every stop. A message, a review and a task that end in that time
  // reach their agents, and the Workers go on.
  const reviewed = edit(db, create(db, { title: 'Reviewed', manager_id: garden }), {
    ceiling: 'needs_what_changes',
    ceiling_holder: holder,
  });
  before.tickets = ids(db, 'tickets');
  const review_notice = () =>
    db.read((sql) =>
      sql.get("SELECT state FROM needs WHERE kind='review_notice' AND recipient_id=?", [garden]),
    );
  const builds = f.core.conversations.get(read(db, seeds).conversation_id!)!;
  scripted_instance_controls(
    f.core.options.backend_registry,
    builds.record.backend_key,
  ).capabilities.turns.wakesOnBackgroundCompletion = false;
  const event = (turn: TurnToken | null, value: BackendEventValue) =>
    f.core.take_backend_event(turn, value, { conversation_id: builds.record.conversation_id });
  await event(builds.running_turn!.token, new TurnEnded({ ending: 'completed' }));
  await event(null, new BackgroundTaskStarted({ task_id: 'build', task_description: 'Build' }));
  await say(worker(beds), 'And then this.', 'queue');
  const digs = read(db, beds).conversation_id!;
  const stop = f.core.force_stop.bind(f.core);
  vi.spyOn(f.core, 'force_stop').mockImplementation(async (id, origin) => {
    if (id !== builds.record.conversation_id) return stop(id, origin);
    await vi.waitFor(async () => expect(await f.core.is_running(digs)).toBe(false));
    await event(null, new BackgroundTaskEnded({ task_id: 'build', task_status: 'completed' }));
    propose(db, reviewed, 'Plan.');
    // No Ticket on the list starts work now, and a server that ends here stores nothing closed.
    await poll();
    expect(read(db, paths).conversation_id).toBeNull();
    expect(
      db.read((sql) => sql.all('SELECT * FROM recipient_lifecycles WHERE retiring=1')),
    ).toEqual([]);
    return stop(id, origin);
  });
  const managers = dirname(folder);
  renameSync(managers, `${managers}-real`);
  symlinkSync(`${managers}-real`, managers);
  await expect(remove()).rejects.toThrow('root is a symlink');
  rmSync(managers);
  renameSync(`${managers}-real`, managers);
  nothing_gone();
  expect(review_notice()).toEqual({ state: 'open' });
  const heard = (id: string) =>
    db.read((sql) =>
      sql
        .all<{ payload: string }>(
          "SELECT payload FROM conversation_events WHERE conversation_id=? AND kind='prompt'",
          [id],
        )
        .map((row) => row.payload)
        .join(),
    );
  await vi.waitFor(async () => {
    expect(heard(digs)).toContain('And then this.');
    expect(heard(builds.record.conversation_id)).toContain('Build');
  }, 5_000);
  await vi.waitFor(async () => {
    await poll();
    expect(read(db, paths).conversation_id).not.toBeNull();
  }, 5_000);
  expect((await say(worker(beds), 'Go on.')).conversation_id).toBe(digs);

  // An archive does not wait for a Manager that hangs, and a restore opens the same chat again.
  const chat = (await say(holder, 'Hello again.')).conversation_id!;
  vi.mocked(f.core.force_stop).mockImplementationOnce(() => new Promise(() => {}));
  limits.wait = 0.3;
  await archive_manager(f.core, db, garden, {
    principal: OWNER,
    now: time,
  });
  limits.wait = 10;
  expect(read(db, reviewed.id)).toMatchObject({ manager_id: garden, ceiling_holder: holder });
  await expect(say(holder, 'Are you there?')).rejects.toThrow('archived');
  db.write((tx) => {
    restore_manager(tx, garden, { principal: OWNER, now: time() });
    // An old chat can still name its Manager by a replaced id. That Manager is not deleted.
    tx.run('INSERT INTO manager_id_replacements(legacy_id,manager_id) VALUES(?,?)', [
      'si_garden',
      garden,
    ]);
    tx.run(
      'UPDATE conversations SET identity_environment_variables=replace(identity_environment_variables,?,?) WHERE conversation_id=?',
      [garden, 'si_garden', chat],
    );
  });
  expect((await say(holder, 'Welcome back.')).conversation_id).toBe(chat);

  // The same delete then finishes, also with a done Ticket.
  const done = advance(db, create(db, { title: 'Done', manager_id: garden })).id;

  // A crash cuts the delete short after the move of the files. Startup reads the Manager row: the
  // files of a Manager that remains go back, and those of a deleted one go.
  const start = () => db.read((sql) => settle_quarantined_manager_files(sql, f.database_path));
  const note = (path: string) => readFileSync(join(path, 'notes.md'), 'utf8');
  writeFileSync(join(folder, 'notes.md'), 'first');
  quarantine_manager_files(f.database_path, garden);
  start();
  expect([note(folder), readdirSync(quarantine)]).toEqual(['first', []]);

  // Files never go over a folder that is there, and a name that is not a delete stays.
  const kept = quarantine_manager_files(f.database_path, garden)!.quarantine;
  mkdirSync(folder);
  writeFileSync(join(folder, 'notes.md'), 'second');
  writeFileSync(join(quarantine, 'saved'), 'held');
  start();
  expect([note(folder), note(kept)]).toEqual(['second', 'first']);

  const kept_tickets = db.read((sql) =>
    sql.all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [garden]),
  );
  expect(kept_tickets.map(({ id }) => id)).toEqual(expect.arrayContaining([done, reviewed.id]));
  expect((await remove()).deleted_ticket_ids.sort()).toEqual(kept_tickets.map(({ id }) => id));
  expect(() => db.read((sql) => read_manager(sql, garden))).toThrow('manager not found');
  start();
  expect(readdirSync(quarantine)).toEqual(['saved']);
}, 20_000);

// Distinct risk: a background task, a step or a new conversation of the Worker holds a delete back.
// In the other delete tests no Worker gets another conversation.
test('a delete goes through whatever its Worker is doing', async () => {
  const { f, db, garden, orchard, folder, quarantine, say, remove } = home();
  const start = async (title: string) => {
    const { id } = create(db, { title });
    return { id, conversation_id: (await say(worker(id))).conversation_id! };
  };
  const agent = (conversation_id: string) => f.core.conversations.get(conversation_id)!;
  const end_turn = async (conversation_id: string) => {
    const state = agent(conversation_id);
    const ended = new TurnEnded({ ending: 'completed' });
    await f.core.take_backend_event(state.running_turn!.token, ended);
  };
  const remove_ticket = (id: string) =>
    delete_ticket({ database: db, conversations: f.core, principal: OWNER, id }, null, time);

  // No turn runs, but a background task or a step does.
  const [builds, steps, other] = [
    await start('Builds'),
    await start('Steps'),
    await start('Other'),
  ];
  const state = agent(builds.conversation_id);
  scripted_instance_controls(
    f.core.options.backend_registry,
    state.record.backend_key,
  ).capabilities.turns.wakesOnBackgroundCompletion = false;
  const task = new BackgroundTaskStarted({ task_id: 'build', task_description: 'Build' });
  await f.core.take_backend_event(state.running_turn!.token, task);
  await end_turn(builds.conversation_id);
  await end_turn(steps.conversation_id);
  db.write((tx) =>
    tx.run("UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=?", [steps.id]),
  );
  const stops = vi.spyOn(f.core, 'force_stop');
  expect(db.read((sql) => sql.all('SELECT task_id FROM conversation_background_tasks'))).toEqual([
    { task_id: 'build' },
  ]);

  // A restart ends during the stop, so the Ticket has no conversation at the save.
  const stop = f.core.force_stop.bind(f.core);
  let restart_ends = () => {};
  vi.spyOn(f.core, 'kill_for_restart').mockImplementationOnce(async (_id, _ticket, finish) => {
    await new Promise<void>((resolve) => (restart_ends = resolve));
    await finish(null);
  });
  const restart = restart_worker(f.core, db, OWNER, builds.id, { now: time });
  await vi.waitFor(() => expect(f.core.kill_for_restart).toHaveBeenCalled());
  stops.mockImplementationOnce(async (id, origin) => {
    restart_ends();
    await restart;
    expect(read(db, builds.id).conversation_id).toBeNull();
    return stop(id, origin);
  });
  await remove_ticket(builds.id);

  // Another conversation is linked at the save. Its agent stops too.
  stops.mockImplementationOnce(async (id, origin) => {
    db.write((tx) => {
      tx.run('UPDATE tickets SET conversation_id=NULL WHERE id=?', [other.id]);
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [other.conversation_id, steps.id]);
    });
    return stop(id, origin);
  });
  expect(await f.core.is_running(other.conversation_id)).toBe(true);
  await remove_ticket(steps.id);
  await vi.waitFor(() => expect(agent(other.conversation_id).child === null).toBe(true));
  expect(ids(db, 'tickets')).toEqual([other.id]);

  // A step after the save fails. The Manager is gone, so its folder does not come back.
  await say({ kind: 'manager', id: garden });
  vi.spyOn(f.core, 'close_after_stop').mockImplementationOnce(() => {
    throw new Error('synthetic close failure');
  });
  await expect(remove()).rejects.toThrow('synthetic close failure');
  expect(ids(db, 'managers')).toEqual([orchard]);
  expect(existsSync(folder)).toBe(false);
  expect(readdirSync(quarantine).filter((name) => name.startsWith(garden))).toEqual([]);
}, 20_000);
