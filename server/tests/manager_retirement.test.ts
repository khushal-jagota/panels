import { run_due } from '../schedules/clock.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { PromptDeliveryStarted } from '../conversation/contracts.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import {
  create_manager,
  read_manager,
  restore_manager,
  set_manager_settled,
} from '../managers/data.ts';
import {
  save as save_schedule,
  schedule,
  settings,
  list_schedules,
  stop as stop_schedule,
} from '../schedules/data.ts';
import { manager_deletion_blocks } from '../tickets/data/blocks.ts';
import { archive_manager, delete_manager } from '../managers/service.ts';
import { list_managers, list_manager_summaries } from '../managers/views.ts';
import { send_message } from '../message_delivery/service.ts';
import {
  configure_conversation_start,
  read_agent_conversation,
} from '../runtime/conversation_start.ts';
import { setup } from './conversation_core_fixture.ts';
import { advance, create, edit, now, propose, read, worker } from './ticket_fixture.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());
const time = () => now + 5;
const manager = (db: Database, title: string) =>
  db.write((tx) => create_manager(tx, { title, project_id: 'project_vylo', clock })).id;
const CHIEF_TARGET = { kind: 'chief' as const, id: 'chief' };
let running: ReturnType<typeof setup> | undefined;
afterEach(async () => {
  await running?.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  running = undefined;
});
const source_holder = (db: Database) =>
  db.read((sql) =>
    sql.get("SELECT responsible_kind,responsible_manager_id FROM measure_sources WHERE id='rain'"),
  );
const notices_to = (db: Database, id: string) =>
  db.read((sql) =>
    sql
      .all<{ ticket_id: string }>(
        "SELECT DISTINCT ticket_id FROM needs WHERE recipient_id=? AND state='open' ORDER BY ticket_id",
        [id],
      )
      .map((row) => row.ticket_id),
  );

// Distinct risks: an agent that stays reachable or loses its chat, reviews that fall to the User,
// Tickets left without a holder, a Worker that runs on after its Ticket is gone, and a caller
// below the Chief. No other test stops a Manager. One home runs the whole life of two Managers.
test('a Manager settles, archives, comes back and is deleted, and its work always has a holder', async () => {
  const f = setup();
  running = f;
  const db = f.database;
  configure_conversation_start(db, { db_path: f.database_path, workspace_root: '/synthetic' });
  db.write((tx) =>
    tx.run("INSERT INTO manager_launch_defaults VALUES(1,'codex','sample-primary',NULL)"),
  );
  const garden = manager(db, 'Garden');
  const orchard = manager(db, 'Orchard');
  const holder: Principal = { kind: 'manager', id: garden };
  const to_orchard = { kind: 'manager' as const, id: orchard };
  /** The Manager reviews a proposal on this open Ticket. */
  const parked = (title: string) => {
    const ticket = edit(db, create(db, { title, manager_id: garden }), {
      ceiling: 'needs_what_changes',
      ceiling_holder: holder,
    });
    propose(db, ticket, `Plan for ${title}.`);
    return ticket.id;
  };
  const paths = parked('Paths');
  const beds = advance(db, create(db, { title: 'Beds', manager_id: garden })).id;
  db.write((tx) =>
    tx.run(
      `INSERT INTO measure_sources(id,name,project_id,account,responsible_kind,responsible_manager_id,
       responsibility_revision,source_revision,created_at,updated_at)
       VALUES('rain','Rain','project_vylo','gauge','manager',?,1,1,?,?)`,
      [garden, now, now],
    ),
  );
  const say = (to: Principal, text: string) =>
    send_message(f.core, db, clock, { principal: OWNER, conversationId: null }, to, text);
  const state = (id: string) => db.read((sql) => read_manager(sql, id).item);

  // The clock never polls inside either pause. A one-time wake still needs a visible result.
  const wake = (name: string, rule: Record<string, unknown>) =>
    db.write((tx) =>
      save_schedule(
        tx,
        holder,
        name,
        { zone: 'UTC', times: ['12:01'], note: 'Check the beds.', ...rule },
        now,
        false,
      ),
    ).next_at!;
  const once = { once: '2026-07-04' };
  const due = wake('Water', once);
  const skipped = (name: string, reason: string) =>
    expect(db.read(settings)[0].schedules).toContainEqual(
      expect.objectContaining({ name, last_at: due, next_at: null, result: 'skipped', reason }),
    );

  // Only the owner and the Chief settle, archive and restore.
  const settle = (principal: Principal, settled: boolean, id = garden) =>
    db.write((tx) => set_manager_settled(tx, id, { settled, principal, clock }).settled);
  const archive = (principal: Principal, tickets_to: typeof CHIEF_TARGET | null) =>
    archive_manager(f.core, db, garden, { tickets_to, principal, now: time });
  const restore = (principal: Principal) =>
    db.write((tx) => restore_manager(tx, garden, { principal, now: time() }));
  const forbidden = expect.objectContaining({ code: 'agent_forbidden' });
  // Only the Manager that owns the schedule can read, edit or stop it.
  expect(db.read((sql) => list_schedules(sql, to_orchard))).toEqual([]);
  expect(() => db.read((sql) => schedule(sql, to_orchard, 'Water'))).toThrow('Schedule not found');
  expect(() =>
    db.write((tx) => save_schedule(tx, to_orchard, 'Water', { note: 'Wrong' }, now, true)),
  ).toThrow('Schedule not found');
  expect(() => db.write((tx) => stop_schedule(tx, to_orchard, 'Water'))).toThrow(
    'Schedule not found',
  );
  const pending = () =>
    db.read((sql) =>
      sql.all("SELECT summary FROM needs WHERE kind='schedule_wake' AND state='open'"),
    );
  const queue = (name: string) => {
    wake(name, once);
    db.write((tx) => run_due(tx, schedule(tx, holder, name).id, due));
    expect(pending()).toHaveLength(1);
  };
  queue('Settle');
  expect(settle(CHIEF, true)).toBe(true);
  expect.soft(pending()).toHaveLength(0);
  expect(db.read(settings)).toEqual([]);
  db.write((tx) =>
    set_manager_settled(tx, garden, {
      settled: false,
      principal: CHIEF,
      clock: new TestClock(new Date(due * 1000).toISOString()),
    }),
  );
  skipped('Water', 'The Manager was settled.');
  expect
    .soft(db.read((sql) => schedule(sql, holder, 'Settle')))
    .toMatchObject({ result: 'skipped', last_at: due, reason: 'The Manager was settled.' });
  for (const principal of [CHIEF, OWNER]) {
    expect(settle(principal, true)).toBe(true);
    expect(settle(principal, false)).toBe(false);
  }
  for (const principal of [holder, to_orchard, worker(paths)]) {
    expect(() => settle(principal, true), principal.kind).toThrow(forbidden);
    expect(() => restore(principal), principal.kind).toThrow(forbidden);
    await expect(archive(principal, CHIEF_TARGET)).rejects.toEqual(forbidden);
  }
  expect(() => settle(CHIEF, true, 'chief')).toThrow(
    expect.objectContaining({ code: 'validation' }),
  );

  // A refusal comes before the stop, so the Manager keeps working.
  const started = await say(holder, 'Water the beds.');
  expect(started.fate).toBeInstanceOf(PromptDeliveryStarted);
  const conversation = started.conversation_id!;
  await expect(archive(OWNER, null)).rejects.toMatchObject({ detail: { ticket_ids: [paths] } });
  const damage = (reason: string | null) =>
    db.write((tx) =>
      tx.run('UPDATE tickets SET integrity_error_reason=? WHERE id=?', [reason, paths]),
    );
  damage('unreadable');
  await expect(archive(OWNER, CHIEF_TARGET)).rejects.toThrow('Ticket "Paths" is damaged');
  damage(null);
  expect(await f.core.is_running(conversation)).toBe(true);

  queue('Archive');
  wake('Weed', once);
  wake('Daily', { daily: true });
  // Archive stops it in the middle of a turn and hands over its open work.
  expect((await archive(CHIEF, CHIEF_TARGET)).moved_ticket_ids).toEqual([paths]);
  expect(await f.core.is_running(conversation)).toBe(false);
  expect(read(db, paths)).toMatchObject({
    manager_kind: 'chief',
    manager_id: null,
    ceiling_holder: CHIEF,
    pending_proposal: { body: 'Plan for Paths.' },
  });
  expect(read(db, beds).manager_id).toBe(garden);
  expect(source_holder(db)).toMatchObject({ responsible_kind: 'chief' });
  expect(notices_to(db, garden)).toEqual([]);
  expect(notices_to(db, 'chief')).toContain(paths);
  await expect(say(holder, 'Are you there?')).rejects.toThrow('archived');
  expect(() => create(db, { manager_id: garden })).toThrow('archived');
  expect(() => edit(db, read(db, paths), { manager_id: garden })).toThrow('archived');
  expect(() => settle(OWNER, false)).toThrow('archived');
  const page = { limit: 10, offset: 0 };
  const all = { project_id: null, search: null, settled: null };
  db.read((sql) => {
    expect(list_managers(sql, null).map((item) => item.id)).toEqual([orchard]);
    expect(list_manager_summaries(sql, page, all).page).toMatchObject({
      match_count: 1,
      not_shown: { archived: 1 },
    });
    expect(list_manager_summaries(sql, page, { ...all, archived: true }).managers).toMatchObject([
      { id: garden, archived_at: time() },
    ]);
  });

  // Restore brings back the same chat. The Ticket that moved stays where it went.
  expect(db.read(settings)).toEqual([]);
  db.write((tx) => restore_manager(tx, garden, { principal: OWNER, now: due + 86400 }));
  skipped('Water', 'The Manager was settled.');
  skipped('Weed', 'The Manager was archived.');
  expect.soft(pending()).toHaveLength(0);
  expect
    .soft(db.read((sql) => schedule(sql, holder, 'Archive')))
    .toMatchObject({ result: 'skipped', last_at: due, reason: 'The Manager was archived.' });
  expect(db.read((sql) => schedule(sql, holder, 'Daily')).next_at).toBe(due + 2 * 86400);
  expect(state(garden)).toMatchObject({ settled: false, archived_at: null });
  expect(read(db, paths).manager_id).toBeNull();
  expect((await say(holder, 'Welcome back.')).conversation_id).toBe(conversation);

  // A Worker that does not stop keeps its Ticket, its Ticket's source and the Manager.
  const seeds = parked('Seeds');
  // A delete takes the newest Ticket first, and the fixture creates all of them at one time.
  db.write((tx) => tx.run('UPDATE tickets SET created_at=created_at+1 WHERE id=?', [seeds]));
  const seeds_worker = await say(worker(seeds), 'Start.');
  db.write((tx) =>
    tx.run(
      "UPDATE measure_sources SET responsible_kind='ticket',responsible_ticket_id=? WHERE id='rain'",
      [seeds],
    ),
  );
  const remove = (id: string, tickets: Parameters<typeof delete_manager>[4]['tickets']) =>
    delete_manager(f.core, db, id, f.database_path, { principal: OWNER, now: time, tickets });
  const stop = vi
    .spyOn(f.core, 'kill_for_restart')
    .mockRejectedValueOnce(new Error('the stop was not confirmed'));
  await expect(remove(garden, null)).rejects.toMatchObject({ code: 'validation' });
  await expect(remove(garden, { kind: 'delete' })).rejects.toMatchObject({
    code: 'retry_later',
    message: expect.stringContaining('Ticket "Seeds" was not deleted'),
    detail: { ticket_id: seeds },
  });
  expect(stop.mock.calls[0][0]).toBe(seeds_worker.conversation_id);
  expect(read(db, seeds).manager_id).toBe(garden);
  expect(source_holder(db)).toMatchObject({ responsible_kind: 'ticket' });
  expect((await say(holder, 'Still here?')).conversation_id).toBe(conversation);

  // Delete with a move: open and done Tickets go to the chosen Manager. Done work asks nothing.
  await expect(
    remove(garden, { kind: 'move', to: { kind: 'manager', id: garden } }),
  ).rejects.toThrow('another Manager');
  const kept = db.read((sql) =>
    sql.all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [garden]),
  );
  const { moved_ticket_ids } = await remove(garden, { kind: 'move', to: to_orchard });
  expect(moved_ticket_ids.sort()).toEqual(kept.map((row) => row.id));
  expect(kept.map((row) => row.id)).toContain(beds);
  expect(read(db, seeds)).toMatchObject({ manager_id: orchard, ceiling_holder: to_orchard });
  expect(read(db, beds)).toMatchObject({ manager_id: orchard, stage: 'done' });
  expect(notices_to(db, orchard)).toEqual([seeds]);
  expect(() => state(garden)).toThrow();
  expect(() => db.read((sql) => schedule(sql, holder, 'Daily'))).toThrow('Schedule not found');

  // A delete with Tickets warns about each open Ticket elsewhere that it leaves without a blocker.
  // Not about its own Tickets, one that something else still blocks, or a block that is done.
  const elsewhere = manager(db, 'Meadow');
  const waiting = (title: string, manager_id: string, blocked_by_ticket_ids: string[]) =>
    create(db, { title, manager_id, blocked_by_ticket_ids }).id;
  const freed = waiting('Mow', elsewhere, [seeds, beds]);
  const outside = [freed, waiting('Rake', elsewhere, [seeds, paths])];
  outside.push(waiting('Bale', elsewhere, [beds]));
  const inside = waiting('Sow', orchard, [seeds]);
  expect(db.read((sql) => manager_deletion_blocks(sql, orchard))).toEqual([
    { id: freed, title: 'Mow' },
  ]);

  // Delete with its Tickets: Workers stop, and sources go to The Boss.
  const { deleted_ticket_ids } = await remove(orchard, { kind: 'delete' });
  expect(deleted_ticket_ids.sort()).toEqual([...kept.map((row) => row.id), inside].sort());
  expect(await f.core.is_running(seeds_worker.conversation_id!)).toBe(false);
  expect(
    db
      .read((sql) => sql.all<{ id: string }>('SELECT id FROM tickets'))
      .map((row) => row.id)
      .sort(),
  ).toEqual([paths, ...outside].sort());
  expect(read_agent_conversation(db, `manager_${orchard}`)).toBeNull();
  expect(source_holder(db)).toMatchObject({ responsible_kind: 'chief' });
});
