import { afterEach, expect, test, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TestClock } from '../core/clock.ts';
import { CHIEF, OWNER, PlannerError, type Principal } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import {
  create_manager,
  preview_manager_deletion,
  read_manager,
  restore_manager,
} from '../managers/data.ts';
import { archive_manager, delete_manager, run_manager_retirement } from '../managers/service.ts';
import { quarantine_manager_files, settle_quarantined_manager_files } from '../files/lifecycle.ts';
import { delete_ticket } from '../tickets/deletion.ts';
import { is_blocked } from '../tickets/data/blocks.ts';
import { load_ticket_for_write } from '../tickets/data/index.ts';
import { send_message } from '../message_delivery/service.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { Mover } from '../needs/mover.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { setup } from './conversation_core_fixture.ts';
import { advance, create, edit, now, propose, read, worker } from './ticket_fixture.ts';

const limits = vi.hoisted(() => ({ together: 32, workers: 200, manager: 60 }));
vi.mock('../tickets/deletion_configuration.ts', () => ({
  get WORKERS_STOPPED_TOGETHER() {
    return limits.together;
  },
  get WORKERS_STOP_LIMIT_SECONDS() {
    return limits.workers;
  },
}));
vi.mock('../managers/configuration.ts', () => ({
  get MANAGER_STOP_LIMIT_SECONDS() {
    return limits.manager;
  },
}));

const clock = new TestClock(new Date(now * 1000).toISOString());
const time = () => now + 5;
let running: ReturnType<typeof setup> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(limits, { together: 32, workers: 200, manager: 60 });
  await running?.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  running = undefined;
});
function home() {
  const f = setup();
  running = f;
  const db = f.database;
  configure_conversation_start(db, { db_path: f.database_path, workspace_root: '/synthetic' });
  db.write((tx) =>
    tx.run("INSERT INTO manager_launch_defaults VALUES(1,'codex','sample-primary',NULL)"),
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
  const workers = [];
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

  // The agreement holds while its facts hold. A recap and a turn that ends are not its facts.
  const agreed = preview();
  expect(agreed).toMatchObject({ title: 'Garden', open: 5, done: 0 });
  expect(agreed.blocks.map((block) => block.id)).toEqual([outside]);
  edit(db, read(db, busy), { recap: 'Dug the first bed.' });
  await f.core.interrupt(workers[2]!);
  expect(preview().confirmation).toBe(agreed.confirmation);
  const extra = ticket('Extra').id;
  await expect(remove(agreed.confirmation)).rejects.toMatchObject({
    code: 'revision_conflict',
    message:
      "The Manager's Tickets changed, so nothing was deleted. Check the new numbers and try again.",
  });
  expect(await f.core.is_running(workers[0]!)).toBe(true);
  await delete_ticket(
    { database: db, conversations: f.core, principal: OWNER, id: extra },
    true,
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

  // Hold the first stop, and change things in that time.
  const stop = f.core.stop_worker.bind(f.core);
  let late = '';
  let freed = false;
  const answers: Record<string, string> = {};
  const ask = (name: string, question: () => Promise<unknown>) =>
    question().then(
      () => (answers[name] = 'done'),
      (error: Error) => (answers[name] = error.message),
    );
  const asked: Promise<unknown>[] = [];
  const stops = vi.spyOn(f.core, 'stop_worker').mockImplementation(async (...args) => {
    if (late === '') {
      late = ticket('Late').id;
      edit(db, moves_in, { manager_id: garden });
      edit(db, read(db, leaves), { manager_id: orchard });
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
    return stop(...args);
  });
  const result = await remove(preview().confirmation);
  await Promise.all(asked);

  expect(freed).toBe(false);
  expect(stops.mock.calls.map(([, id]) => id).sort()).toEqual([busy, damaged, waits].sort());
  for (const id of workers) expect(await f.core.is_running(id)).toBe(false);
  expect(result.deleted_ticket_ids.sort()).toEqual([busy, damaged, blocker, waits].sort());
  expect(result.moved_ticket_ids.sort()).toEqual([late, moves_in.id].sort());
  expect(ids(db, 'tickets')).toEqual(
    [late, moves_in.id, leaves, outside, reviewed.id, other_block].sort(),
  );
  for (const id of [late, moves_in.id]) expect(read(db, id).manager_kind).toBe('chief');
  expect(read(db, leaves).manager_id).toBe(orchard);
  // Its review went to its own supervisor, and it still loads.
  expect(db.read((sql) => load_ticket_for_write(sql, reviewed.id))).toMatchObject({
    ceiling_holder: { kind: 'manager', id: orchard },
    pending_proposal: { body: 'Plan.' },
  });
  expect(ids(db, 'managers')).toEqual([orchard]);
  expect(existsSync(folder)).toBe(false);
  expect(answers).toEqual({
    restore: 'manager not found',
    preview: 'manager not found',
    'second delete': 'manager not found',
  });
}, 20_000);

// Distinct risk: a delete that cannot finish loses work, or leaves its Tickets or its Manager
// closed. The other delete tests all reach the end, or refuse before the first stop.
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

  const stop = f.core.stop_worker.bind(f.core);
  vi.spyOn(f.core, 'stop_worker').mockImplementation(async (conversation_id, id, origin) => {
    if (id === beds) return stop(conversation_id, id, origin);
    await vi.waitFor(async () =>
      expect(await f.core.is_running(read(db, beds).conversation_id!)).toBe(false),
    );
    // No Ticket on the list starts work now, and a server that ends here stores no closed Ticket.
    await poll();
    expect(read(db, paths).conversation_id).toBeNull();
    expect(
      db.read((sql) =>
        sql.all("SELECT * FROM recipient_lifecycles WHERE recipient_kind='ticket' AND retiring=1"),
      ),
    ).toEqual([]);
    throw new Error('the stop was not confirmed');
  });
  await expect(remove()).rejects.toMatchObject({
    code: 'retry_later',
    message:
      'Nothing was deleted, because Regular Staff cannot confirm that the Worker on Ticket "Seeds" stopped. 1 other Worker stopped. Try again, or restart it.',
    detail: { ticket_id: seeds },
    // Not a failed expectation of the stop above.
    cause: expect.objectContaining({ message: 'the stop was not confirmed' }),
  });
  nothing_gone();
  await poll();
  expect(read(db, paths).conversation_id).not.toBeNull();
  expect((await say(worker(beds), 'Go on.')).conversation_id).toBe(read(db, beds).conversation_id);

  // A machine that is away never answers. The delete gives up in time, and a late answer deletes
  // nothing. A message that waited for a Worker still reaches it.
  await say(worker(seeds));
  const [away, next] = [beds, seeds, paths].sort().map((id) => read(db, id));
  await say(worker(next!.id), 'And then this.', 'queue');
  let answer = () => {};
  vi.mocked(f.core.stop_worker).mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => (answer = resolve));
    return stop(...args);
  });
  Object.assign(limits, { together: 1, workers: 1 });
  const gave_up = expect(remove()).rejects.toMatchObject({
    code: 'retry_later',
    message: `Nothing was deleted, because Regular Staff cannot confirm that the Worker on Ticket "${away!.title}" stopped. Try again.`,
  });
  await vi.waitFor(() =>
    expect(f.core.stop_worker).toHaveBeenCalledWith(
      away!.conversation_id,
      away!.id,
      expect.anything(),
    ),
  );
  await f.core.interrupt(next!.conversation_id!);
  expect(await f.core.is_running(next!.conversation_id!)).toBe(false);
  await gave_up;
  await vi.waitFor(async () => expect(await f.core.is_running(next!.conversation_id!)).toBe(true));
  // Every Worker without an answer counts, not only the one that has its name in the text.
  const first_answer = answer;
  Object.assign(limits, { together: 32, workers: 0.3 });
  await expect(remove()).rejects.toMatchObject({
    message: expect.stringContaining(
      `Worker on Ticket "${away!.title}" and 2 more Workers stopped. Try again.`,
    ),
  });
  limits.workers = 200;
  first_answer();
  await vi.waitFor(async () => expect(await f.core.is_running(away!.conversation_id!)).toBe(false));
  nothing_gone();
  await say(worker(away!.id), 'Go on again.');

  // The Manager itself does not stop. A review that arrives then waits, and it hears it later.
  vi.mocked(f.core.stop_worker).mockImplementation(stop);
  const reviewed = edit(db, create(db, { title: 'Reviewed', manager_id: garden }), {
    ceiling: 'needs_what_changes',
    ceiling_holder: holder,
  });
  before.tickets = ids(db, 'tickets');
  const review_notice = () =>
    db.read((sql) =>
      sql.get("SELECT state FROM needs WHERE kind='review_notice' AND recipient_id=?", [garden]),
    );
  vi.spyOn(f.core, 'kill').mockImplementationOnce(async () => {
    propose(db, reviewed, 'Plan.');
    await poll();
    throw new PlannerError('retry_later', 'the stop was not confirmed');
  });
  await expect(remove()).rejects.toMatchObject({
    message: expect.stringMatching(
      /^Nothing was deleted, because Regular Staff cannot confirm that the Manager stopped\. \d Workers stopped\. Try again, or restart them\.$/,
    ),
    cause: expect.objectContaining({ message: 'the stop was not confirmed' }),
  });
  nothing_gone();
  let late_stop = () => {};
  vi.mocked(f.core.kill).mockImplementationOnce(
    () => new Promise<void>((resolve) => (late_stop = resolve)),
  );
  limits.manager = 0.5;
  await expect(remove()).rejects.toMatchObject({
    message: expect.stringContaining('cannot confirm that the Manager stopped'),
  });
  limits.manager = 60;
  late_stop();
  nothing_gone();
  expect(review_notice()).toEqual({ state: 'open' });
  const { moved_ticket_ids } = await archive_manager(f.core, db, garden, {
    tickets_to: { kind: 'chief', id: 'chief' },
    principal: OWNER,
    now: time,
  });
  expect(moved_ticket_ids).toContain(reviewed.id);
  expect(read(db, reviewed.id).ceiling_holder).toEqual(CHIEF);

  // The same delete then finishes, also with a done Ticket and an archived Manager.
  db.write((tx) => restore_manager(tx, garden, { principal: OWNER, now: time() }));
  const done = advance(db, create(db, { title: 'Done', manager_id: garden })).id;
  expect((await remove()).deleted_ticket_ids).toEqual([done]);
  expect(() => db.read((sql) => read_manager(sql, garden))).toThrow('manager not found');
}, 20_000);

// Distinct risk: a crash between the move of the files and the save loses the files of a Manager
// that remains, or keeps those of a deleted one. Nothing else reads the quarantine at startup.
test('startup finishes the files of a Manager delete that a crash cut short', () => {
  const { f, db, garden, folder, quarantine } = home();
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

  db.write((tx) => tx.run('DELETE FROM managers WHERE id=?', [garden]));
  start();
  expect(readdirSync(quarantine)).toEqual(['saved']);
});
