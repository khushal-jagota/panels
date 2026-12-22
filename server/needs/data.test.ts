/**
 * Offer rules the behavior suite does not reach: a backlog pauses review notices but not error
 * alerts, automatic work limited to new Tickets offers nothing older, and a restart reopens a
 * notice that never reached delivery. The fixture writes Tickets without the door, so each case
 * derives its needs by hand, as `apply()` does after each write.
 */
import { expect, test, vi } from 'vitest';
import { ConversationStartRequest, PromptDeliveryRefused } from '../conversation/contracts.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { AutomaticStartAdmission } from '../conversation/start_admission/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { manager_agent_key } from '../managers/data.ts';
import { message_content_text, text_message_content } from '../conversation/message_content.ts';
import { TestClock } from '../core/clock.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { Mover } from './mover.ts';
import { OWNER } from '../core/contracts.ts';
import * as tickets from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { apply } from '../tickets/core/apply.ts';
import {
  accept,
  create,
  edit,
  fail_step,
  fixture,
  fixture_path,
  manager,
  now,
  propose,
  read,
} from '../tests/ticket_fixture.ts';
import type { NoticeRecipient } from './contracts.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { write_model_enablement } from '../conversation/backend_state.ts';
import * as needs from './data.ts';
import { save as save_schedule, schedule } from '../schedules/data.ts';
import { run_due } from '../schedules/clock.ts';

test('a backlog pauses a review notice, and a queued one is dropped until resume', () => {
  const db = fixture();
  const id = manager(db, 'Deferred work');
  const holder = { kind: 'manager' as const, id };
  const ticket = propose(
    db,
    edit(db, create(db, { manager_id: id }), { ceiling_holder: holder }),
    'Review later',
  );
  db.write((tx) => needs.reconcile_ticket_needs(tx, ticket.id, now));
  const queued = db.write((tx) => needs.claim_notice_submission(tx, holder, { now }))!;
  expect(queued.message).toContain('filed a proposal');
  db.write((tx) =>
    tickets.set_ticket_backlog(tx, ticket.id, { is_backlogged: true, principal: OWNER, now }),
  );
  // The queued message leaves delivery's queue: it is dropped, and the notice waits.
  expect(db.write((tx) => needs.admit_notice_submission(tx, queued.submission_id, now + 1))).toBe(
    'ticket_backlogged',
  );
  expect(db.read((sql) => needs.notice_recipients(sql, { now: now + 2 }))).toEqual([]);
  // An error alert still reaches the Manager while the Ticket is backlogged.
  fail_step(db, ticket.id, 'actual failure', now + 3);
  db.write((tx) => needs.reconcile_ticket_needs(tx, ticket.id, now + 3));
  const alert = db.write((tx) => needs.claim_notice_submission(tx, holder, { now: now + 4 }))!;
  expect(alert.message).toContain('actual failure');
  expect(alert.message).not.toContain('filed a proposal');
  db.write((tx) =>
    tickets.set_ticket_backlog(tx, ticket.id, { is_backlogged: false, principal: OWNER, now }),
  );
  expect(
    db.write((tx) => needs.claim_notice_submission(tx, holder, { now: now + 5 }))?.message,
  ).toContain('filed a proposal');
});

test('a queued review that returns to the same holder names the latest mover', () => {
  const db = fixture();
  const chief = { kind: 'chief', id: 'chief' } as const;
  const question = 'Does the change cover the Brief?';
  const ticket = propose(
    db,
    create(db, { stage_review_questions: { needs_what_changes: [question] } }),
    'Review this.',
  );
  const review_note = 'Do the totals add up?\n\nIs the date format right?';
  expect(() => edit(db, ticket, { ceiling_holder: chief, review_note }, chief, now)).toThrow(
    'Only the User',
  );
  expect(() => edit(db, ticket, { review_note }, OWNER, now)).toThrow('goes with a move');
  edit(db, ticket, { ceiling_holder: chief, review_note }, OWNER, now);
  const stale = db.write((tx) => needs.claim_notice_submission(tx, chief, { now }))!;
  expect(stale.message).toContain('The User moved the review of Test ticket to you.');
  expect(stale.message).toContain(
    `  Review questions\n  1. ${question}\n  2. Do the totals add up? (from the User)\n  3. Is the date format right? (from the User)`,
  );

  // The next move ends the note. The stage's own question stays.
  edit(db, ticket, { ceiling_holder: OWNER }, OWNER, now);
  edit(db, ticket, { ceiling_holder: chief }, chief, now);

  expect(db.write((tx) => needs.admit_notice_submission(tx, stale.submission_id, now))).toBe(
    'notice_occasion_ended',
  );
  const current = db.write((tx) => needs.claim_notice_submission(tx, chief, { now }))!;
  // The owner's takeover still reaches the Chief, before the newer review in the same batch.
  expect(current.message).toContain(
    `The User took over the What Changes review of Ticket \`${ticket.id}\` (Test ticket). You no longer decide whether to approve this stage.\n- You now hold the review of Test ticket.`,
  );
  expect(current.message).not.toContain('The User moved the review');
  expect(current.message.split(question)).toHaveLength(2);
  expect(current.message).not.toContain('from the User');

  // The Chief returns it voluntarily. No former-holder notice goes back to the Chief.
  edit(db, ticket, { ceiling_holder: OWNER }, chief, now);
  expect(db.write((tx) => needs.claim_notice_submission(tx, chief, { now }))).toBeNull();

  // An approval ends the review, so the Ticket does not keep its note.
  const noted = edit(db, ticket, { ceiling_holder: chief, review_note }, OWNER, now);
  expect(JSON.stringify(noted.workflow)).toContain('Do the totals add up?');
  expect(JSON.stringify(accept(db, noted, 'what_changes').workflow)).not.toContain(
    'Do the totals add up?',
  );
});

test('automatic work for new Tickets only offers their notices', () => {
  const db = fixture();
  const copied = create(db, { now: 1, title: 'Copied' });
  const fresh = create(db, { now: 2, title: 'Trial' });
  for (const ticket of [copied, fresh]) {
    fail_step(db, ticket.id, 'stopped', 3);
    db.write((tx) => needs.reconcile_ticket_needs(tx, ticket.id, 3));
  }
  db.write((tx) =>
    needs.write_source_failure_notice(tx, {
      source_id: 'source',
      episode: 1,
      responsibility_revision: 1,
      recipient: { kind: 'chief', id: 'chief' },
      summary: 'A source failed.',
      now: 3,
    }),
  );
  const options = { now: 3, automatic_tickets_created_after: 2 };
  const chief = { kind: 'chief' as const, id: 'chief' };
  expect(db.read((sql) => needs.notice_recipients(sql, options))).toEqual([chief]);
  const message = db.write((tx) => needs.claim_notice_submission(tx, chief, options))!.message;
  expect(message).toContain(fresh.id);
  expect(message).not.toContain(copied.id);
  expect(message).not.toContain('A source failed.');
});

test('the mover reopens unsent notices and reaches online Managers while offline notices wait', async () => {
  const db = fixture();
  const clock = new TestClock(new Date(now * 1000).toISOString());
  const starts = new AutomaticStartAdmission({ clock: () => clock.nowUnix() });
  starts.configure_destinations((destination) => destination === HOME_MACHINE_ID);
  for (let i = 0; i <= starts.limit; i++) {
    const id = manager(db, `Manager ${i}`);
    db.write((tx) => {
      tx.run('INSERT INTO agents(agent_key,machine_id) VALUES (?,?)', [
        manager_agent_key(id),
        i < starts.limit ? ORIGINAL_MAC_MACHINE_ID : HOME_MACHINE_ID,
      ]);
      needs.write_delivery_failure_notice(tx, {
        submission_id: id,
        sender: { kind: 'manager', id },
        summary: i < starts.limit ? 'Offline' : 'Online',
        now: now - starts.limit + i,
      });
      // At restart the mover can run before the clock replaces the online Manager's old wake.
      if (i === starts.limit) {
        const actor = { kind: 'manager' as const, id };
        const name = 'Latest only';
        const first = save_schedule(
          tx,
          actor,
          name,
          { daily: true, times: ['11:00'], zone: 'UTC', note: 'First note' },
          now - 2 * 86400,
          false,
        ).next_at!;
        run_due(tx, schedule(tx, actor, name).id, first);
        // A time edit cannot retract a pending note. A changed note must explain the skip.
        const edit = (patch: Record<string, unknown>) =>
          save_schedule(tx, actor, name, patch, first + 1, true);
        const waiting = () =>
          tx.get("SELECT summary FROM needs WHERE kind='schedule_wake' AND state='open'");
        edit({ times: ['11:01'] });
        expect.soft(waiting()).toBeTruthy();
        expect.soft(edit({ note: 'Old wake' })).toMatchObject({
          last_at: first,
          result: 'skipped',
          reason: expect.stringMatching(/note changed/i),
        });
        expect(waiting()).toBeFalsy();
        run_due(tx, schedule(tx, actor, name).id, schedule(tx, actor, name).next_at!);
        // Keep only the newest failure for each schedule in the same held batch.
        for (let day = 1; day <= 6; day++)
          needs.write_schedule_notice(
            tx,
            'harvest',
            actor,
            'Failure day ' + day,
            now - (7 - day) * 86400,
            'schedule_failure',
          );
        needs.write_schedule_notice(
          tx,
          'compost',
          actor,
          'Other failure',
          now - 86400,
          'schedule_failure',
        );
      }
      // A stopped process took these notices but never handed them to delivery.
      const claimed = needs.claim_notice_submission(
        tx,
        { kind: 'manager', id },
        { now: now - 86400 },
      );
      expect(claimed).not.toBeNull();
      if (i === starts.limit) expect(claimed!.message).toContain('Old wake');
    });
  }
  const system = new InMemoryConversationSystem();
  const send = vi.spyOn(system, 'send');
  const loop = new Mover({
    database: db,
    clock,
    conversation_system: Object.assign(system, { start_admission: starts }),
    assert_database_owned() {},
    workspace_context: { db_path: fixture_path(db), workspace_root: null },
  });
  expect(db.read((sql) => sql.all('SELECT DISTINCT state,submission_id FROM needs'))).toEqual([
    { state: 'open', submission_id: null },
  ]);
  for (let pass = 0; pass < 2; pass++) {
    await loop.poll_once();
    await loop.drain();
  }
  expect(send.mock.calls.map(([, content]) => message_content_text(content))).toEqual([
    expect.stringContaining('Online'),
  ]);
  const sent = message_content_text(send.mock.calls[0]![1]);
  expect(sent).not.toContain('Old wake');
  expect(sent.match(/Failure day \d/g)).toEqual(['Failure day 6']);
  expect(sent).toContain('Other failure');
  expect(db.read((sql) => needs.notice_recipients(sql, { now: now + 5 }))).toHaveLength(
    starts.limit,
  );
});

// Risk: on 22 December one notice that could not be sent was tried 59,000 times in two hours.
test('a recipient that fails waits longer each time and hears soon after the cause is gone', async () => {
  const db = fixture();
  const clock = new TestClock(new Date(now * 1000).toISOString());
  const system = new InMemoryConversationSystem();
  const starts = new AutomaticStartAdmission({ clock: () => clock.nowUnix() });
  Object.assign(system, { start_admission: starts });
  const send = vi.spyOn(system, 'send');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const claim = vi.spyOn(needs, 'claim_notice_submission');
  const chief = { kind: 'chief' as const, id: 'chief' };
  const [failing, healthy, reset] = ['Failing', 'Healthy', 'Reset'].map((title) => {
    const id = manager(db, title);
    db.write((tx) =>
      tx.run('INSERT INTO agents(agent_key,machine_id) VALUES (?,?)', [
        manager_agent_key(id),
        HOME_MACHINE_ID,
      ]),
    );
    return { kind: 'manager' as const, id };
  });
  const notice = (sender: NoticeRecipient, summary: string) =>
    db.write((tx) =>
      needs.write_delivery_failure_notice(tx, {
        submission_id: summary,
        sender,
        summary,
        now: clock.nowUnix(),
      }),
    );
  // The Chief fails before its conversation is known, and the Manager at the start check.
  const enable = (enabled: boolean) =>
    db.write((tx) => {
      for (const row of tx.all<{ backend: BackendInstanceId; model: string }>(
        'SELECT employee_backend AS backend,employee_launch_model AS model FROM chief_settings ' +
          'UNION SELECT manager_backend,manager_model FROM managers WHERE id=?',
        [failing!.id],
      ))
        write_model_enablement(tx, row.backend, row.model, enabled);
    });
  db.write((tx) =>
    tx.run("UPDATE managers SET manager_model='other-model' WHERE id=?", [healthy!.id]),
  );
  enable(false);
  notice(chief, 'For the Chief');
  notice(failing!, 'For the failing Manager');
  const loop = new Mover({
    database: db,
    clock,
    conversation_system: system,
    assert_database_owned() {},
    workspace_context: { db_path: fixture_path(db), workspace_root: null },
  });
  const later = (seconds: number) =>
    clock.set(new Date((clock.nowUnix() + seconds) * 1000).toISOString());
  /** Let the real loop run this many seconds later. It takes this many notices, then rests. */
  const takes = async (count: number, seconds: number, wake = () => loop.wake()) => {
    later(seconds);
    claim.mockClear();
    wake();
    await vi.waitFor(() => expect(claim.mock.calls.length).toBeGreaterThanOrEqual(count));
    await loop.settled();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(claim).toHaveBeenCalledTimes(count);
  };
  try {
    await takes(2, 0, () => loop.start(60));
    await takes(0, 4);
    // Others are not held up, and a new notice for a failing recipient joins the wait.
    notice(healthy!, 'For the healthy Manager');
    notice(chief, 'Second for the Chief');
    await takes(1, 0);
    expect(send).toHaveBeenCalledTimes(1);
    await takes(2, 1);
    await takes(0, 9);
    await takes(2, 1);
    // Three tries each, and one line for each error.
    expect(logged).toHaveBeenCalledTimes(2);
    // A new model choice ends the wait. No notice was lost.
    enable(true);
    await vi.waitFor(() => {
      later(1);
      loop.wake();
      const sent = send.mock.calls.map(([, content]) => message_content_text(content)).join();
      for (const text of ['- For the Chief', '- Second for the Chief', '- For the failing Manager'])
        expect(sent.split(text)).toHaveLength(2);
    });
    expect(clock.nowUnix()).toBeLessThan(now + 35);
    await loop.settled();

    // A new conversation that is refused is let go slowly, after the ledger settled the refusal.
    // The mover runs meanwhile, and that conversation must not look like a change that helps.
    send.mockImplementation(async (_id, _content, options) => {
      db.write((tx) =>
        needs.settle_submission(tx, options.sender_message_id!, 'refused', clock.nowUnix()),
      );
      loop.wake();
      return new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' });
    });
    vi.spyOn(system, 'kill').mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 20)),
    );
    notice(reset!, 'For the reset Manager');
    await takes(1, 1);
    await takes(0, 4);
    await takes(1, 1);
    await takes(0, 9);

    // With no free start place, the notice stays due and the mover does not spin.
    vi.spyOn(starts, 'try_start').mockReturnValue(false);
    notice(healthy!, 'Later');
    vi.spyOn(system, 'is_running').mockResolvedValue(false);
    await takes(1, 0);
    expect(db.read((sql) => needs.notice_recipients(sql, { now: clock.nowUnix() }))).toEqual([
      healthy,
    ]);
  } finally {
    logged.mockRestore();
    claim.mockRestore();
    await loop.stop({ deadline: performance.now() / 1000 + 1 });
  }
});

/** A send back needs the Worker's conversation. */
function with_conversation<T extends { id: string }>(db: ReturnType<typeof fixture>, ticket: T): T {
  db.write((tx) =>
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['c_' + ticket.id, ticket.id]),
  );
  return ticket;
}
const send_back = (proposal_id: number, operation_id: string, message: string | null) => ({
  operation_id,
  command: { decision: 'send_back', field: 'what_changes', proposal_id, message },
});

test('a stranded send-back reason does not follow a Ticket past its approved stage', () => {
  const db = fixture();
  const ticket = with_conversation(db, create(db));
  const first = propose(db, ticket, 'First.');
  const reason = send_back(first.proposal_id, 'op-revision', 'Revise this stage.');
  db.write((tx) => {
    apply(tx, 'decide', ticket.id, reason.operation_id, reason.command, OWNER, now);
    // The old server let a replacement park while that reason was still waiting.
    tx.run('UPDATE tickets SET pending_proposal=?,proposal_id=proposal_id+1 WHERE id=?', [
      JSON.stringify(first.pending_proposal),
      ticket.id,
    ]);
    step_attempts.close_open_attempt(tx, ticket.id, now);
  });
  const parked = read(db, ticket.id);
  expect(db.read((sql) => step_attempts.current_send_back(sql, parked))?.delivery).toBe('waiting');
  const next = accept(db, parked, 'what_changes', 'needs_implementation');
  expect(db.read((sql) => step_attempts.current_send_back(sql, next))).toBeNull();
  expect(
    db
      .read((sql) => step_attempts.decision_notes(sql, next.step_attempt!.attempt_id))
      .map((note) => note.operation_id),
  ).not.toContain(reason.operation_id);
});

test('a send-back without guidance stops the turn once across retries', async () => {
  const db = fixture();
  const ticket = with_conversation(db, create(db));
  const proposed = propose(db, ticket, 'First.');
  const x = send_back(proposed.proposal_id, 'op-replayed', null);
  const decide = () =>
    db.write((tx) => apply(tx, 'decide', ticket.id, x.operation_id, x.command, OWNER, now));
  const stopping = () =>
    db.read((sql) =>
      sql.all<{ turn_stop_origin: string }>(
        "SELECT turn_stop_origin FROM needs WHERE state='stopping'",
      ),
    );
  decide();
  expect(stopping().map((row) => JSON.parse(row.turn_stop_origin))).toEqual([
    { reason: 'ticket_sent_back', principal: OWNER, subsystem: 'worker_mover' },
  ]);
  const system = new InMemoryConversationSystem();
  const conversation_id = 'c_' + ticket.id;
  await system.start_conversation(
    new ConversationStartRequest({
      conversation_id,
      model: 'fixture',
      workspace_folder: '/workspace',
    }),
  );
  await system.send(conversation_id, text_message_content('Active turn'), {
    sender_label: 'Owner',
  });
  const interrupt = vi.spyOn(system, 'interrupt');
  const loop = new Mover({
    database: db,
    clock: new TestClock('2026-07-04T10:00:00+00:00'),
    conversation_system: system,
    assert_database_owned() {},
    workspace_context: {
      db_path: fixture_path(db),
      workspace_root: null,
      automatic_tickets_created_after: now + 1,
    },
    steps: {
      connect_database: () => db,
      conversation_system: system,
      worker_type_registry: configured_worker_type_registry(),
      now: () => now,
    },
  });
  try {
    await loop.poll_once();
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(conversation_id, {
      reason: 'ticket_sent_back',
      principal: OWNER,
      subsystem: 'worker_mover',
    });
    decide();
    await loop.poll_once();
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(stopping()).toEqual([]);
  } finally {
    await loop.stop({ deadline: performance.now() / 1000 + 1 });
  }
});
