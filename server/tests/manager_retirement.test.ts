import { afterEach, expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { PromptDeliveryStarted } from '../conversation/contracts.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import { create_manager, read_manager, restore_manager } from '../managers/data.ts';
import { archive_manager, delete_manager } from '../managers/service.ts';
import { list_managers, list_manager_summaries } from '../managers/views.ts';
import { send_message } from '../message_delivery/service.ts';
import {
  configure_conversation_start,
  read_agent_conversation,
} from '../runtime/conversation_start.ts';
import { setup } from './conversation_core_fixture.ts';
import { advance, create, edit, now, propose, read } from './ticket_fixture.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());
const time = () => now + 5;
const manager = (db: Database, title: string) =>
  db.write((tx) => create_manager(tx, { title, project_id: 'project_vylo', clock })).id;
let running: ReturnType<typeof setup> | undefined;
afterEach(async () => {
  await running?.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  running = undefined;
});

function home(behavior?: Parameters<typeof setup>[0]) {
  const f = setup(behavior);
  running = f;
  const db = f.database;
  configure_conversation_start(db, { db_path: f.database_path, workspace_root: '/synthetic' });
  db.write((tx) =>
    tx.run("INSERT INTO manager_launch_defaults VALUES(1,'codex','sample-primary',NULL)"),
  );
  const garden = manager(db, 'Garden');
  const holder: Principal = { kind: 'manager', id: garden };
  /** The Manager reviews a proposal on one open Ticket, and the User holds the other's ceiling. */
  const held = edit(db, create(db, { title: 'Paths', manager_id: garden }), {
    ceiling: 'needs_what_changes',
    ceiling_holder: holder,
  });
  propose(db, held, 'Lay the paths.');
  const done = advance(db, create(db, { title: 'Beds', manager_id: garden }));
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
  return { ...f, db, garden, holder, held, done, say };
}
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

// Distinct risk: an archive that leaves the agent reachable, loses its conversation, or gives its
// open reviews to the User. No other test stops a Manager and brings the same conversation back.
test('archive stops a working Manager, hands over its open work, and restore continues its chat', async () => {
  const f = home({ behavior: { events: [] } });
  const { db, garden, holder, held, done } = f;
  const started = await f.say(holder, 'Water the beds.');
  expect(started.fate).toBeInstanceOf(PromptDeliveryStarted);
  const conversation = started.conversation_id!;

  const archive = (principal: Principal, tickets_to: typeof CHIEF_TARGET | null) =>
    archive_manager(f.core, db, garden, { tickets_to, principal, now: time });
  await expect(archive(holder, CHIEF_TARGET)).rejects.toMatchObject({ code: 'agent_forbidden' });
  await expect(archive(OWNER, null)).rejects.toMatchObject({ detail: { ticket_ids: [held.id] } });
  const damage = (reason: string | null) =>
    db.write((tx) =>
      tx.run('UPDATE tickets SET integrity_error_reason=? WHERE id=?', [reason, held.id]),
    );
  damage('unreadable');
  await expect(archive(OWNER, CHIEF_TARGET)).rejects.toThrow('Ticket "Paths" is damaged');
  damage(null);
  expect(await f.core.is_running(conversation)).toBe(true);

  expect((await archive(CHIEF, CHIEF_TARGET)).moved_ticket_ids).toEqual([held.id]);
  expect(await f.core.is_running(conversation)).toBe(false);
  expect(read(db, held.id)).toMatchObject({
    manager_kind: 'chief',
    manager_id: null,
    ceiling_holder: CHIEF,
    pending_proposal: { body: 'Lay the paths.' },
  });
  expect(read(db, done.id).manager_id).toBe(garden);
  expect(source_holder(db)).toEqual({ responsible_kind: 'chief', responsible_manager_id: null });
  expect(notices_to(db, garden)).toEqual([]);
  expect(notices_to(db, 'chief')).toContain(held.id);

  // Every way to give it work refuses, and lists of Managers in use leave it out.
  await expect(f.say(holder, 'Are you there?')).rejects.toThrow('archived');
  expect(() => create(db, { manager_id: garden })).toThrow('archived');
  expect(() => edit(db, read(db, held.id), { manager_id: garden })).toThrow('archived');
  const page = { limit: 10, offset: 0 };
  const all = { project_id: null, search: null, settled: null };
  db.read((sql) => {
    expect(list_managers(sql, null)).toEqual([]);
    expect(list_manager_summaries(sql, page, all).page).toMatchObject({
      not_shown: { archived: 1 },
    });
    expect(list_manager_summaries(sql, page, { ...all, archived: true }).managers).toMatchObject([
      { id: garden, archived_at: time() },
    ]);
  });

  db.write((tx) => restore_manager(tx, garden, { principal: OWNER, now: time() }));
  expect(db.read((sql) => read_manager(sql, garden).item)).toMatchObject({
    settled: false,
    archived_at: null,
  });
  expect(read(db, held.id).manager_id).toBeNull();
  expect((await f.say(holder, 'Welcome back.')).conversation_id).toBe(conversation);
});

const CHIEF_TARGET = { kind: 'chief' as const, id: 'chief' };

// Distinct risk: a delete that strands Tickets, or that tells the new holder to act on done work.
test('delete moves every Ticket to the chosen Manager and removes only the old Manager', async () => {
  const f = home();
  const { db, garden, holder, held, done } = f;
  const orchard = manager(db, 'Orchard');
  await f.say(holder, 'Water the beds.');
  const remove = (tickets: Parameters<typeof delete_manager>[4]['tickets']) =>
    delete_manager(f.core, db, garden, f.database_path, { principal: OWNER, now: time, tickets });

  await expect(remove(null)).rejects.toMatchObject({ code: 'validation' });
  await expect(remove({ kind: 'move', to: { kind: 'manager', id: garden } })).rejects.toThrow(
    'another Manager',
  );
  const to = { kind: 'manager' as const, id: orchard };
  expect(new Set((await remove({ kind: 'move', to })).moved_ticket_ids)).toEqual(
    new Set([held.id, done.id]),
  );
  expect(read(db, held.id)).toMatchObject({ manager_id: orchard, ceiling_holder: to });
  expect(read(db, done.id)).toMatchObject({ manager_id: orchard, stage: 'done' });
  expect(notices_to(db, orchard)).toEqual([held.id]);
  expect(source_holder(db)).toEqual({
    responsible_kind: 'manager',
    responsible_manager_id: orchard,
  });
  expect(() => db.read((sql) => read_manager(sql, garden))).toThrow();
});

// Distinct risk: a Worker that does not stop. The Manager and the rest must stay, and a retry
// must finish. A lost failure would orphan a running Worker.
test('delete with its Tickets keeps the Manager when a Worker does not stop', async () => {
  const f = home();
  const { db, garden, holder, held, done } = f;
  const worker = await f.say({ kind: 'ticket', id: held.id }, 'Start.');
  db.write((tx) =>
    tx.run(
      "UPDATE measure_sources SET responsible_kind='ticket',responsible_manager_id=NULL,responsible_ticket_id=? WHERE id='rain'",
      [held.id],
    ),
  );
  const { conversation_id } = await f.say(holder, 'Water the beds.');
  const stop = vi
    .spyOn(f.core, 'kill_for_restart')
    .mockRejectedValueOnce(new Error('the stop was not confirmed'));
  const remove = () =>
    delete_manager(f.core, db, garden, f.database_path, {
      principal: OWNER,
      now: time,
      tickets: { kind: 'delete' },
    });

  await expect(remove()).rejects.toMatchObject({
    code: 'retry_later',
    message: expect.stringContaining('Ticket "Paths" was not deleted'),
    detail: { ticket_id: held.id },
  });
  expect(stop.mock.calls[0][0]).toBe(worker.conversation_id);
  expect(source_holder(db)).toMatchObject({ responsible_kind: 'ticket' });
  expect(read(db, held.id).manager_id).toBe(garden);
  expect((await f.say(holder, 'Still here?')).conversation_id).toBe(conversation_id);

  expect((await remove()).deleted_ticket_ids).toContain(held.id);
  expect(db.read((sql) => sql.all('SELECT id FROM tickets'))).toEqual([]);
  expect(() => read(db, done.id)).toThrow();
  expect(read_agent_conversation(db, `manager_${garden}`)).toBeNull();
  expect(source_holder(db)).toMatchObject({ responsible_kind: 'chief' });
});
