import { run_due } from '../schedules/clock.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { RETENTION_SECONDS } from '../ticket_workspaces/contracts.ts';
import { read_workspace_states_for_tickets } from '../ticket_workspaces/data.ts';
import { cleanup_local_workspaces } from '../ticket_workspaces/filesystem.ts';
import { TestClock } from '../core/clock.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { PromptDeliveryStarted } from '../conversation/contracts.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import {
  create_manager,
  preview_manager_deletion,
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
import { tickets_reviewed_from_outside } from '../tickets/data/index.ts';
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

// Risk: an agent stays reachable or loses its chat, its reviews fall to the User, or Tickets stay
// without a holder.
test('a Manager settles, archives, comes back and is deleted, and its work always has a holder', async () => {
  const f = setup();
  running = f;
  const db = f.database;
  configure_conversation_start(db, { db_path: f.database_path, workspace_root: '/synthetic' });
  db.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-primary',NULL)",
    ),
  );
  const garden = manager(db, 'Garden');
  const orchard = manager(db, 'Orchard');
  const holder: Principal = { kind: 'manager', id: garden };
  const to_orchard = { kind: 'manager' as const, id: orchard };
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

  const settle = (principal: Principal, settled: boolean, id = garden) =>
    db.write((tx) => set_manager_settled(tx, id, { settled, principal, clock }).settled);
  const archive = (principal: Principal) =>
    archive_manager(f.core, db, garden, { principal, now: time });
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
  const settledSchedule = expect.objectContaining({ name: 'Water', manager_state: 'settled' });
  expect(db.read((sql) => list_schedules(sql, holder))).toContainEqual(settledSchedule);
  expect(db.read(settings)[0]?.schedules).toContainEqual(settledSchedule);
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
    await expect(archive(principal)).rejects.toEqual(forbidden);
  }
  const boss = () => db.read((sql) => sql.get("SELECT * FROM managers WHERE id='chief'"));
  const boss_chat = (await say(CHIEF, 'Look at the garden.')).conversation_id!;
  const boss_before = boss();
  const never = 'The Boss can never be settled, archived or deleted';
  for (const principal of [OWNER, CHIEF, holder, worker(paths)]) {
    expect(() => settle(principal, true, 'chief')).toThrow(never);
    const o = { principal, now: time };
    await expect(archive_manager(f.core, db, 'chief', o)).rejects.toThrow(never);
    for (const tickets of [null, { kind: 'delete' }, { kind: 'move', to: to_orchard }] as const)
      await expect(
        delete_manager(f.core, db, 'chief', f.database_path, { ...o, tickets }),
      ).rejects.toThrow(never);
  }
  expect(() => db.read((sql) => preview_manager_deletion(sql, 'chief'))).toThrow(never);
  // Code that forgets to ask still cannot do it.
  for (const statement of [
    'UPDATE managers SET settled=1',
    "UPDATE managers SET settled=1,archived_at=1 WHERE id='chief'",
    "UPDATE managers SET id='m_heir' WHERE id='chief'",
    'DELETE FROM managers',
  ])
    expect(() => db.write((tx) => tx.run(statement)), statement).toThrow(never);
  expect(boss()).toEqual(boss_before);
  expect(await f.core.is_running(boss_chat)).toBe(true);

  const started = await say(holder, 'Water the beds.');
  expect(started.fate).toBeInstanceOf(PromptDeliveryStarted);
  const conversation = started.conversation_id!;
  const damage = (reason: string | null) =>
    db.write((tx) =>
      tx.run('UPDATE tickets SET integrity_error_reason=? WHERE id=?', [reason, paths]),
    );
  // A damaged Ticket cannot move, but it stays with its Manager here.
  damage('unreadable');
  expect(await f.core.is_running(conversation)).toBe(true);

  queue('Archive');
  wake('Weed', once);
  wake('Daily', { daily: true });
  await archive(CHIEF);
  damage(null);
  expect(await f.core.is_running(conversation)).toBe(false);
  expect(read(db, paths)).toMatchObject({
    manager_id: garden,
    ceiling_holder: holder,
    pending_proposal: { body: 'Plan for Paths.' },
  });
  expect(read(db, beds).manager_id).toBe(garden);
  const homes = join(dirname(f.database_path), 'archived-tickets');
  const work = join(homes, paths, 'worktree', 'not-merged.txt');
  mkdirSync(dirname(work), { recursive: true });
  writeFileSync(work, 'work');
  const states = db.read((sql) => read_workspace_states_for_tickets(sql, [paths]));
  await cleanup_local_workspaces(
    homes,
    new Map(states.map((state) => [state.ticket_id, state])),
    now + 10 * RETENTION_SECONDS,
    {
      admit_path: (path) => path,
      snapshot_ticket_scratch: () => [],
      prune_ticket_scratch: () => true,
    },
  );
  expect(readFileSync(work, 'utf8')).toBe('work');
  expect(source_holder(db)).toMatchObject({ responsible_manager_id: garden });
  expect(notices_to(db, 'chief')).not.toContain(paths);
  await expect(say(holder, 'Are you there?')).rejects.toThrow('archived');
  expect(() => create(db, { manager_id: garden })).toThrow('archived');
  const pond = create(db, { title: 'Pond', manager_id: orchard });
  expect(() => edit(db, pond, { manager_id: garden })).toThrow('archived');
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

  const archivedSchedule = expect.objectContaining({ name: 'Daily', manager_state: 'archived' });
  expect(db.read((sql) => list_schedules(sql, holder))).toContainEqual(archivedSchedule);
  expect(db.read(settings)[0]?.schedules).toContainEqual(archivedSchedule);
  db.write((tx) => restore_manager(tx, garden, { principal: OWNER, now: due + 86400 }));
  skipped('Water', 'The Manager was settled.');
  skipped('Weed', 'The Manager was archived.');
  expect.soft(pending()).toHaveLength(0);
  expect
    .soft(db.read((sql) => schedule(sql, holder, 'Archive')))
    .toMatchObject({ result: 'skipped', last_at: due, reason: 'The Manager was archived.' });
  expect(db.read((sql) => schedule(sql, holder, 'Daily')).next_at).toBe(due + 2 * 86400);
  expect(state(garden)).toMatchObject({ settled: false, archived_at: null });
  expect(read(db, paths).manager_id).toBe(garden);
  expect((await say(holder, 'Welcome back.')).conversation_id).toBe(conversation);

  const seeds = parked('Seeds');
  const seeds_worker = await say(worker(seeds), 'Start.');
  db.write((tx) =>
    tx.run(
      "UPDATE measure_sources SET responsible_kind='ticket',responsible_manager_id=NULL,responsible_ticket_id=? WHERE id='rain'",
      [seeds],
    ),
  );
  const remove = (id: string, tickets: Parameters<typeof delete_manager>[4]['tickets']) =>
    delete_manager(f.core, db, id, f.database_path, { principal: OWNER, now: time, tickets });
  await expect(remove(garden, null)).rejects.toMatchObject({ code: 'validation' });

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
  expect(notices_to(db, orchard).sort()).toEqual([paths, seeds].sort());
  expect(() => state(garden)).toThrow();
  expect(() => db.read((sql) => schedule(sql, holder, 'Daily'))).toThrow('Schedule not found');

  // A delete with Tickets warns about each open Ticket elsewhere that it leaves without a blocker.
  // Not about its own Tickets, one that something else still blocks, or a block that is done.
  const elsewhere = manager(db, 'Meadow');
  const waiting = (title: string, manager_id: string, blocked_by_ticket_ids: string[]) =>
    create(db, { title, manager_id, blocked_by_ticket_ids }).id;
  const gate = create(db, { title: 'Gate', manager_id: elsewhere }).id;
  const freed = waiting('Mow', elsewhere, [seeds, beds]);
  const outside = [gate, freed, waiting('Rake', elsewhere, [seeds, gate])];
  outside.push(waiting('Bale', elsewhere, [beds]));
  const inside = waiting('Sow', orchard, [seeds]);
  expect(db.read((sql) => manager_deletion_blocks(sql, orchard))).toEqual([
    { id: freed, title: 'Mow' },
  ]);

  // Risk: to find the Tickets that a Manager reviews for others, an archive or a delete reads the
  // long texts of every Ticket. The home does nothing else during that read.
  const plan = db.read((sql) => {
    const steps: { detail: string }[] = [];
    const all: ReadSql['all'] = (query, parameters) => {
      steps.push(...sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, parameters));
      return sql.all(query, parameters);
    };
    tickets_reviewed_from_outside({ ...sql, all }, orchard);
    return steps.map((step) => step.detail);
  });
  expect(plan[0]).toContain('USING COVERING INDEX');

  const { deleted_ticket_ids } = await remove(orchard, { kind: 'delete' });
  expect(deleted_ticket_ids.sort()).toEqual([...kept.map((row) => row.id), pond.id, inside].sort());
  expect(await f.core.is_running(seeds_worker.conversation_id!)).toBe(false);
  expect(
    db
      .read((sql) => sql.all<{ id: string }>('SELECT id FROM tickets'))
      .map((row) => row.id)
      .sort(),
  ).toEqual(outside.sort());
  expect(read_agent_conversation(db, `manager_${orchard}`)).toBeNull();
  expect(source_holder(db)).toMatchObject({ responsible_kind: 'chief' });
});
