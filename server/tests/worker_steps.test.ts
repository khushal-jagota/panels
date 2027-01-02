import type { SqlParameters, TransactionSql } from '../core/database/contracts.ts';
import { setup as core_setup } from './conversation_core_fixture.ts';
import { copy_writers } from '../files/page_writers.ts';
import { copy_sent_back_files } from '../tickets/sent_back_copies.ts';
import { tickets_with_copies_due } from '../tickets/data/sent_back_files.ts';
import { read_filed_file } from '../tickets/proposal_files.ts';
import { send_message } from '../message_delivery/service.ts';
import { settle_message } from '../message_delivery/data/messages.ts';
import { VendorSessionCursorRebound } from '../conversation/backends/contracts.ts';
import { RETENTION_SECONDS } from '../ticket_workspaces/contracts.ts';
import { read_workspace_states_for_tickets } from '../ticket_workspaces/data.ts';
import {
  PromptDeliveryUncertainEventPayload,
  PromptDiscardedEventPayload,
  PromptEventPayload,
} from '../conversation/events.ts';
import { pre_dispatch_validate, settle_submission } from '../needs/data.ts';
import { worker_step_message_id_for_attempt } from '../runtime/worker_memory.ts';
/** Gaps: autonomous orchestration and delivery fates are absent from Ticket route proofs.
 * Reuses Ticket SQLite fixtures and the existing in-memory contract. No provider adapter.
 */
import { afterEach, expect, test, vi } from 'vitest';
import {
  fixture,
  fixture_path,
  requeue_step,
  fail_step,
  create as create_ticket,
  edit,
  read,
  now,
  start_step,
  propose,
  accept,
  advance,
} from './ticket_fixture.ts';
import * as data from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { apply as apply_decision } from '../tickets/core/decide.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { apply } from '../tickets/core/apply.ts';
import { restart_worker } from '../tickets/worker_restart.ts';
import { CHIEF, OWNER, PlannerError, type Principal } from '../core/contracts.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import {
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { read_machine } from '../machines/data.ts';
import { start_ready_worker_step } from '../runtime/worker_step_start.ts';
import { Mover, type MoverOptions } from '../needs/mover.ts';
import { prepare_background_loops } from '../core/loops.ts';
import { dirname } from 'node:path';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { TestClock } from '../core/clock.ts';
import { ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import { Deferred } from '../core/deferred.ts';
import { acquireLock } from '../core/locks/index.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { AutomaticStartAdmission } from '../conversation/start_admission/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import * as readiness from '../runtime/worker_step_readiness.ts';
afterEach(() => vi.restoreAllMocks());
function create(...args: Parameters<typeof create_ticket>): ReturnType<typeof create_ticket> {
  const ticket = create_ticket(...args);
  args[0].write((sql) =>
    sql.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE ticket_id=?", [ticket.id]),
  );
  return ticket;
}
function mover(
  db: ReturnType<typeof fixture>,
  system: InMemoryConversationSystem,
  steps: MoverOptions['steps'],
  extra: Partial<MoverOptions> & { automatic_tickets_created_after?: number } = {},
): Mover {
  return new Mover({
    database: db,
    clock: new TestClock('2026-07-04T10:00:00+00:00'),
    conversation_system: system,
    assert_database_owned() {},
    workspace_context: {
      db_path: fixture_path(db),
      workspace_root: dirname(fixture_path(db)),
      automatic_tickets_created_after: extra.automatic_tickets_created_after,
    },
    steps,
    ...extra,
  });
}
function setup() {
  const db = fixture();
  configure_conversation_start(db, {
    db_path: fixture_path(db),
    workspace_root: dirname(fixture_path(db)),
  });
  const system = new InMemoryConversationSystem();
  const send = system.send.bind(system);
  vi.spyOn(system, 'send').mockImplementation(async (id, content, options) => {
    if (options.recording_receipt?.in_admission) {
      db.write((tx) => options.recording_receipt!.in_admission!(tx, id));
      options.recording_receipt.admitted?.();
    }
    return send(id, content, options);
  });
  const options = {
    connect_database: () => db,
    conversation_system: system,
    worker_type_registry: configured_worker_type_registry(),
    now: () => now,
  };
  return { db, system, options };
}

// Python restart ports: the existing sequential HTTP list cannot interleave a
// Worker proposal or replacement claim with an awaited kill, or race the link lock.
test('the trial automatically starts only new Tickets without changing copied Tickets', async () => {
  const { db, system, options } = setup();
  const copied = create_ticket(db, { now: now - 1 });
  const fresh = create_ticket(db, { now });
  const before = read(db, copied.id);
  const automatic = { ...options, automatic_tickets_created_after: now };
  const loop = mover(db, system, options, { automatic_tickets_created_after: now });
  expect(await loop.poll_once()).toEqual([fresh.id]);
  await loop.drain();
  expect(read(db, copied.id)).toEqual(before);
  expect(read(db, fresh.id).conversation_id).not.toBeNull();
  expect((await start_ready_worker_step(copied.id, automatic)).started).toBe(false);
  expect((await start_ready_worker_step(copied.id, options)).started).toBe(true);
});

test('restart keeps a worker completion that lands during kill', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const old_id = read(db, ticket.id).conversation_id!;
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill').mockImplementation(async (id) => {
    propose(db, read(db, ticket.id), 'Completed while restart waited.');
    await kill(id);
  });
  const result = await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  expect(result.step_queued).toBe(false);
  expect(read(db, ticket.id)).toMatchObject({
    step_attempt: null,
    conversation_id: null,
    pending_proposal: { body: 'Completed while restart waited.' },
  });
  expect(system.backend_prompt_writes(old_id)).toHaveLength(1);
});

test('restart releases the current errored claim generation after kill', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const claimed = read(db, ticket.id);
  fail_step(db, ticket.id, 'delivery uncertain');
  const admitted = read(db, ticket.id);
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill').mockImplementation(async (id) => {
    expect(requeue_step(db, ticket.id, admitted)).toBe(true);
    fail_step(db, ticket.id, 'delivery uncertain');
    await kill(id);
  });
  const result = await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  expect(result).toMatchObject({ step_queued: true, step_waits_for: null });
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  const restarted = read(db, ticket.id);
  expect(restarted.step_attempt?.state).toBe('active');
  expect(restarted.step_attempt!.attempt_id).toBeGreaterThan(admitted.step_attempt!.attempt_id);
  expect(restarted.conversation_id).not.toBe(claimed.conversation_id);
});

// A failed restart cleanup must reopen message admission and retain the source until cleanup
// permits retry.
test('failed restart admits messages to its retained source and requires cleanup before retry', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const old_id = read(db, ticket.id).conversation_id!;
  let cleanup_complete = false;
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill_for_restart').mockImplementation(async (id, _ticket_id, finish) => {
    await kill(id);
    await finish(() => {
      if (!cleanup_complete) throw new PlannerError('retry_later', 'Worker cleanup is not proven');
    });
  });
  const restart = () => restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  const lifecycle = () =>
    db.read((sql) =>
      sql.get<{ retiring: number }>(
        "SELECT retiring FROM recipient_lifecycles WHERE recipient_kind='ticket' AND recipient_id=?",
        [ticket.id],
      ),
    );

  await expect(restart()).rejects.toMatchObject({ code: 'retry_later' });
  expect(lifecycle()).toEqual({ retiring: 0 });
  expect(read(db, ticket.id)).toMatchObject({
    conversation_id: old_id,
    step_attempt: expect.objectContaining({ state: 'errored' }),
  });
  const message = await send_message(
    system,
    db,
    new TestClock(new Date(now * 1000).toISOString()),
    { principal: OWNER, conversationId: null },
    { kind: 'ticket', id: ticket.id },
    'Correction after cleanup failed',
    'queue',
  );
  expect(message.conversation_id).toBe(old_id);
  expect(message.fate).toBeInstanceOf(PromptDeliveryStarted);
  expect(read(db, ticket.id).conversation_id).toBe(old_id);

  await expect(restart()).rejects.toMatchObject({ code: 'retry_later' });
  expect(lifecycle()).toEqual({ retiring: 0 });
  expect(read(db, ticket.id).step_attempt?.state).toBe('errored');

  cleanup_complete = true;
  await expect(restart()).resolves.toMatchObject({ step_queued: true });
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  expect(read(db, ticket.id).conversation_id).not.toBe(old_id);
  expect(lifecycle()).toEqual({ retiring: 0 });
});

test('restart defers the next opener, and the fresh step starts once in a fresh conversation', async () => {
  const { db, system, options } = setup();
  const ticket = edit(db, create(db), { ceiling: 'needs_implementation' });
  await start_ready_worker_step(ticket.id, options);
  const old_id = read(db, ticket.id).conversation_id!;
  let announce_kill!: () => void;
  const kill_started = new Promise<void>((resolve) => (announce_kill = resolve));
  let release_kill!: () => void;
  const may_kill = new Promise<void>((resolve) => (release_kill = resolve));
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill').mockImplementation(async (id) => {
    announce_kill();
    await may_kill;
    await kill(id);
  });
  const restarting = restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  await kill_started;
  try {
    propose(db, read(db, ticket.id), 'Advance before the next opener.');
    let next_settled = false;
    const next_step = start_ready_worker_step(ticket.id, options).then((result) => {
      next_settled = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(next_settled).toBe(true);
    await expect(
      send_message(
        system,
        db,
        new TestClock(new Date(now * 1000).toISOString()),
        { principal: OWNER, conversationId: null },
        { kind: 'ticket', id: ticket.id },
        'stale correction',
        'steer',
      ),
    ).rejects.toMatchObject({ code: 'validation' });
    expect(system.backend_prompt_writes(old_id)).toHaveLength(1);
    release_kill();
    const [restarted, next] = await Promise.all([restarting, next_step]);
    expect(next.started).toBe(false);
    expect(restarted.step_queued).toBe(true);
    expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
    expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
    const current = read(db, ticket.id);
    expect(current.stage).toBe('needs_implementation');
    expect(current.step_attempt?.state).toBe('active');
    expect(current.conversation_id).not.toBeNull();
    expect(current.conversation_id).not.toBe(old_id);
    expect(system.backend_prompt_writes(old_id)).toHaveLength(1);
  } finally {
    release_kill();
    await restarting;
  }
});

// The HTTP restart list never reaches an absent Mac. Admission must not kill,
// start, edit launch configuration, or change its already-owned claim/link.
test('restart refuses a Mac ticket while the Mac is away without changing it', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  db.write((tx) => {
    tx.run("UPDATE tickets SET locale='external',machine_id=? WHERE id=?", [
      ORIGINAL_MAC_MACHINE_ID,
      ticket.id,
    ]);
  });
  const before = read(db, ticket.id);
  const kill = vi.spyOn(system, 'kill');
  const configure = vi.fn();
  await expect(
    restart_worker(system, db, OWNER, ticket.id, {
      now: options.now,
      write_employee_configuration: configure,
    }),
  ).rejects.toMatchObject({
    code: 'validation',
    message: 'Waiting for Mac: restart this Worker once it is back',
    detail: { ticket_id: ticket.id },
  });
  expect(kill).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
  expect(read(db, ticket.id)).toEqual(before);
});
test.each([
  [
    'refused',
    () => new PromptDeliveryRefused({ refusal_reason: 'session_did_not_load' }),
    'queued',
  ],
  ['suppressed', () => new PromptDeliverySuppressed({ reason: 'test suppression' }), 'queued'],
  ['uncertain', () => new PromptDeliveryUncertain(), 'errored'],
  [
    'backend_did_not_start',
    () => new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
    'errored',
  ],
] as const)('delivery %s preserves its attempt outcome', async (_name, fate, expected_state) => {
  const { db, system, options } = setup();
  const ticket = create(db);
  vi.spyOn(system, 'send').mockImplementation(async (_id, _content, sent) => {
    if (sent.recording_receipt?.in_admission) {
      db.write((tx) => sent.recording_receipt!.in_admission!(tx, _id));
      sent.recording_receipt.admitted?.();
    }
    const claimed = read(db, ticket.id);
    expect(sent.sender_message_id).toBe(
      `worker_step_message_${ticket.id}:${claimed.step_attempt!.attempt_id}`,
    );
    expect(
      db.read((sql) =>
        sql.get(
          'SELECT opener_message_id,opener_dispatch FROM ticket_step_attempts WHERE attempt_id=?',
          [claimed.step_attempt!.attempt_id],
        ),
      ),
    ).toEqual({
      opener_message_id: sent.sender_message_id,
      opener_dispatch: 'dispatch_started',
    });
    // The conversation saves a refused start with the machine's own text before it answers.
    if (_name === 'backend_did_not_start')
      db.write((tx) =>
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) SELECT ?,COALESCE(MAX(sequence),0)+1,'prompt_delivery_refused',?,? FROM conversation_events WHERE conversation_id=?",
          [
            _id,
            JSON.stringify({
              sender_message_id: sent.sender_message_id,
              refusal_detail: 'Ticket worktree unavailable: Git is missing on this machine.',
            }),
            now,
            _id,
          ],
        ),
      );
    return fate();
  });
  const result = await start_ready_worker_step(ticket.id, options);
  expect(result.started).toBe(false);
  expect(read(db, ticket.id).step_attempt?.state).toBe(expected_state);
  if (_name === 'backend_did_not_start') {
    expect(read(db, ticket.id).conversation_id).not.toBeNull();
    const { name } = db.read((sql) => read_machine(sql, ticket.machine_id));
    expect(read(db, ticket.id).step_attempt?.error_reason).toBe(
      `could not start (git_missing): Git is missing on ${name}.`,
    );
  }
});
// The 30 Nov Vibestack case: an opener queued behind a running turn arrived after the Worker
// had moved on. Delivery now drops a held opener whose attempt ended, so a busy conversation
// holds the opener instead of holding the step back.
test('an occupied conversation holds the step opener until its turn ends', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const taken = read(db, ticket.id);
  requeue_step(db, ticket.id, taken);
  expect(await system.is_running(taken.conversation_id!)).toBe(true);
  expect((await start_ready_worker_step(ticket.id, options)).delivery_fate).toBe('queued');
  expect(read(db, ticket.id).step_attempt?.state).toBe('active');
  expect(await system.held_prompts(taken.conversation_id!)).toHaveLength(1);
  system.complete_running_turn(taken.conversation_id!);
  await vi.waitFor(() =>
    expect(system.backend_prompt_writes(taken.conversation_id!)).toHaveLength(2),
  );
});
// Risk: a Ticket whose start fails, or whose session is lost, queued a new attempt every second.
test('a step that cannot start waits longer each time, and one that can starts at once', async () => {
  const { db, system, options } = setup();
  let time = now;
  options.now = () => time;
  const clock = new TestClock(new Date(now * 1000).toISOString());
  vi.spyOn(clock, 'nowUnix').mockImplementation(() => time);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failing = create(db);
  const start = vi
    .spyOn(system, 'start_conversation')
    .mockRejectedValue(new Error('start refused'));
  const loop = mover(db, system, options, { clock });
  const starts = async (seconds: number) => {
    time += seconds;
    const started = await loop.poll_once();
    await loop.drain();
    return started;
  };
  try {
    for (const wait of [5, 10, 20, 40]) {
      expect(await starts(0)).toEqual([failing.id]);
      expect(read(db, failing.id)).toMatchObject({
        step_attempt: expect.objectContaining({ state: 'queued' }),
        conversation_id: null,
      });
      expect(await starts(wait - 1)).toEqual([]);
      time += 1;
    }
    expect(logged).toHaveBeenCalledTimes(1);
    expect(await starts(0)).toEqual([failing.id]);
    expect(await starts(1)).toEqual([]);

    // The cause goes: a new model choice ends the wait, and the session is lost instead.
    start.mockRestore();
    const refused = vi
      .spyOn(system, 'send')
      .mockResolvedValue(new PromptDeliveryRefused({ refusal_reason: 'session_did_not_load' }));
    db.write((tx) =>
      tx.run("UPDATE tickets SET employee_launch_reasoning_effort='other' WHERE id=?", [
        failing.id,
      ]),
    );
    expect(await starts(0)).toEqual([failing.id]);
    expect(await starts(4)).toEqual([]);
    // A message that goes through ends it too.
    refused.mockResolvedValue(new PromptDeliveryStarted());
    db.write((tx) =>
      tx.run(
        "INSERT INTO messages(message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) VALUES ('m','ticket',?,'c','1','{}','delivered','a')",
        [failing.id],
      ),
    );
    expect(await starts(0)).toEqual([failing.id]);
    expect(read(db, failing.id).step_attempt?.state).toBe('active');

    // An approval opens the next step, and nothing holds it.
    const approved = accept(db, propose(db, read(db, failing.id), 'Done.', time), 'what_changes');
    expect(approved.stage).toBe('needs_implementation');
    vi.spyOn(system, 'is_running').mockResolvedValue(true);
    // A turn that still runs is no failure and holds no step: the conversation holds the opener.
    expect(await starts(0)).toEqual([failing.id]);
    expect(read(db, failing.id).step_attempt?.state).toBe('active');
  } finally {
    await loop.stop({ deadline: performance.now() / 1000 + 1 });
  }
});
test('late uncertainty cannot overwrite a newer claim', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  vi.spyOn(system, 'send').mockImplementation(async () => {
    const taken = read(db, ticket.id);
    requeue_step(db, ticket.id, taken);
    start_step(db, ticket.id);
    return new PromptDeliveryUncertain();
  });
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id).step_attempt?.state).toBe('active');
});
test('a refused user-stage opener forgets its opener and permits a retry', async () => {
  const { db, system, options } = setup();
  const ticket = create(db, { worker_type: 'new_worker' });
  vi.spyOn(system, 'send').mockResolvedValue(
    new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
  );
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id).step_attempt?.state).toBe('queued');
});
test('an uncertain send-back blocks a refile and retries once in a fresh conversation', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  const id = read(db, ticket.id).conversation_id!;
  expect(system.backend_prompt_writes(id)[0]).toMatchObject({
    content: expect.arrayContaining([
      expect.objectContaining({
        text: expect.stringMatching(/User approved the Brief proposal #\d+\./),
      }),
    ]),
  });
  const proposed = propose(db, read(db, ticket.id), 'Revise this proposal.');
  expect(
    db.write((tx) =>
      apply(
        tx,
        'decide',
        ticket.id,
        'test-reject',
        {
          decision: 'send_back',
          field: 'what_changes',
          proposal_id: proposed.proposal_id,
          message: 'Keep the note.',
        },
        OWNER,
        now,
      ),
    ).receipt?.outcome,
  ).toBe('applied');
  expect(() => propose(db, read(db, ticket.id), 'Too early.')).toThrow(
    'Not filed. The User sent back the What Changes proposal #',
  );
  const starts = new AutomaticStartAdmission({ clock: () => 0 });
  Object.assign(system, { start_admission: starts });
  const send = system.send.bind(system);
  vi.spyOn(system, 'send').mockImplementationOnce(async (...args) => {
    await send(...args);
    return new PromptDeliveryUncertain();
  });
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id).step_attempt?.state).toBe('errored');
  const opener = db.read(
    (sql) =>
      sql.get<{ opener_message_id: string }>(
        "SELECT opener_message_id FROM ticket_step_attempts WHERE ticket_id=? AND state='errored'",
        [ticket.id],
      )!.opener_message_id,
  );
  // The ledger holds the opener's outcome. Uncertain is never resent automatically.
  db.write((tx) =>
    tx.run(
      "INSERT INTO messages(message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) VALUES (?,'ticket',?,?,'{}','{}','uncertain','attempt')",
      [opener, ticket.id, id],
    ),
  );
  expect(db.read((sql) => step_attempts.unresolved_notes(sql, ticket.id))).toHaveLength(1);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
  expect(() => propose(db, read(db, ticket.id), 'Receipt is uncertain.')).toThrow(
    `Ask your supervisor for staff ticket restart-worker ${ticket.id}. It brings the note again.`,
  );
  // An agent that names the note had it. The write is undone, because the restart is next.
  expect(() =>
    db.write((tx) => {
      const { ticket: filed } = apply(tx, 'propose', ticket.id, {
        body: 'Named.',
        principal: { kind: 'ticket', id: ticket.id },
        now,
        read_note: proposed.proposal_id,
      });
      throw new Error(filed.pending_proposal!.body);
    }),
  ).toThrow('Named.');
  expect(system.backend_prompt_writes(id)).toHaveLength(2);
  const result = await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  expect(result.revision_restarted_in_fresh_conversation).toBe(true);
  await start_ready_worker_step(ticket.id, options);
  const fresh = read(db, ticket.id).conversation_id!;
  expect(fresh).not.toBe(id);
  expect(system.backend_prompt_writes(fresh)[0]!.text).toContain(
    `User sent back the What Changes proposal #${proposed.proposal_id} with this note:\nKeep the note.`,
  );
  expect(db.read((sql) => step_attempts.has_undelivered_notes(sql, ticket.id))).toBe(false);
  expect(propose(db, read(db, ticket.id), 'Revised.').pending_proposal?.body).toBe('Revised.');
});
// A legacy upgrade can leave a decision operation without its attempt note.
test('an explicit restart recovers an archived send-back with no receipt evidence', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  const files = { ...options, message_files: new ConversationMessageFiles(fixture_path(db)) };
  await start_ready_worker_step(ticket.id, files);
  const id = read(db, ticket.id).conversation_id!;
  const proposed = propose(db, read(db, ticket.id), 'Revise this proposal.');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const command = {
    decision: 'send_back',
    field: 'what_changes',
    proposal_id: proposed.proposal_id,
    message: 'See the screenshot.',
    attachments: [{ piece: 'image', data: png, media_type: 'image/png', file_name: 'shot.png' }],
  };
  db.write((tx) => {
    const { attachments, ...note } = command;
    apply_decision(tx, ticket.id, 'op-with-picture', note, OWNER, now);
    tx.run("UPDATE api_operations SET command_json=? WHERE operation_id='op-with-picture'", [
      JSON.stringify({ ...note, attachments }),
    ]);
    tx.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE ticket_id=?", [ticket.id]);
  });
  const awaiting = read(db, ticket.id);
  expect(db.read((sql) => step_attempts.current_decision(sql, awaiting))).toMatchObject({
    delivery: 'unknown',
    message: command.message,
  });
  // No attempt holds the note, so only a restart brings its picture. The number alone does not.
  expect(() =>
    db.write((tx) =>
      apply(tx, 'propose', ticket.id, {
        body: 'Too early.',
        principal: { kind: 'ticket', id: ticket.id },
        now,
        read_note: proposed.proposal_id,
      }),
    ),
  ).toThrow(
    `The note has 1 file. Its message did not arrive. Ask your supervisor for staff ticket restart-worker ${ticket.id}. It brings the note again.`,
  );
  // The running turn holds the opener, which has no note to give.
  expect((await start_ready_worker_step(ticket.id, files)).delivery_fate).toBe('queued');
  expect(system.backend_prompt_writes(id)).toHaveLength(1);
  await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  await start_ready_worker_step(ticket.id, files);
  const fresh = read(db, ticket.id).conversation_id!;
  const held = system.backend_prompt_writes(fresh)[0]!.content;
  expect(held).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('See the screenshot.') }),
      expect.objectContaining({ media_type: 'image/png', file_name: 'shot.png' }),
    ]),
  );
  const [, sent, sent_options] = vi.mocked(system.send).mock.calls.at(-1)!;
  const [decision] = sent_options.step_decisions!;
  expect(decision).toMatchObject({
    decision: 'send_back',
    field_label: 'What Changes',
    proposal_id: proposed.proposal_id,
    decided_by: OWNER,
    note: 'See the screenshot.',
    attachment_count: 1,
  });
  expect(sent[0]).toMatchObject({ text: expect.stringMatching(/^User sent back/) });
  expect((sent[0] as { text: string }).text.startsWith(decision!.worker_text + '\n\n')).toBe(true);
});
// The old proposal path could close the attempt that held undelivered feedback. A subsequent
// send-back keeps that feedback in order and carries each decision once.
test('a later send-back carries stranded feedback in order and Done gets no wake', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  await start_ready_worker_step(ticket.id, options);
  const id = read(db, ticket.id).conversation_id!;
  system.complete_running_turn(id);
  const original = propose(db, read(db, ticket.id), 'First revision.');
  db.write((tx) => {
    const send_back = (operation: string, field: string, proposal_id: number, message: string) =>
      apply(
        tx,
        'decide',
        ticket.id,
        operation,
        {
          decision: 'send_back',
          field,
          proposal_id,
          message,
        },
        OWNER,
        now,
      ).receipt?.outcome;
    expect(send_back('first-note', 'what_changes', original.proposal_id, 'First reason.')).toBe(
      'applied',
    );
    // Simulate the already parked refile from the old server.
    tx.run('UPDATE tickets SET pending_proposal=?,proposal_id=proposal_id+1 WHERE id=?', [
      JSON.stringify({ ...original.pending_proposal, field: 'what_changes_2' }),
      ticket.id,
    ]);
    step_attempts.close_open_attempt(tx, ticket.id, now);
    expect(
      send_back('second-note', 'what_changes_2', original.proposal_id + 1, 'Second reason.'),
    ).toBe('applied');
  });
  const attempt_id = read(db, ticket.id).step_attempt!.attempt_id;
  const pending = db.read((sql) => step_attempts.decision_notes(sql, attempt_id));
  expect(pending.map((note) => note.operation_id)).toEqual(['first-note', 'second-note']);
  await start_ready_worker_step(ticket.id, options);
  const writes = system.backend_prompt_writes(id);
  expect(writes).toHaveLength(2);
  expect(writes[1]!.text).toContain(pending.map((note) => note.text).join('\n\n'));
  system.complete_running_turn(id);
  const last = propose(db, advance(db, read(db, ticket.id), 'needs_consequences'), 'Landed.');
  db.write((tx) =>
    apply(
      tx,
      'decide',
      ticket.id,
      'last-note',
      {
        decision: 'approve',
        field: 'consequences',
        proposal_id: last.proposal_id,
        message: 'Last reason.',
      },
      OWNER,
      now,
    ),
  );
  await start_ready_worker_step(ticket.id, options);
  expect(system.backend_prompt_writes(id)).toHaveLength(2);
  // Done opens no attempt, so the supervisor gets the last note.
  expect(read(db, ticket.id).step_attempt).toBeNull();
  expect(db.read((sql) => step_attempts.has_undelivered_notes(sql, ticket.id))).toBe(false);
  expect(
    db.read((sql) =>
      sql.all("SELECT recipient_kind,summary FROM needs WHERE kind='completion_notice'"),
    ),
  ).toEqual([
    { recipient_kind: 'chief', summary: expect.stringContaining('The note:\nLast reason.') },
  ]);
});
test('poll hook, in-flight deduplication, and shutdown share one loop owner', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  let held = true;
  const loop = mover(db, system, options, { before_poll: () => held });
  expect(await loop.poll_once()).toEqual([]);
  held = false;
  expect(await loop.poll_once()).toEqual([ticket.id]);
  expect(await loop.poll_once()).toEqual([]);
  await loop.drain();
  expect(await loop.poll_once()).toEqual([]);
  await loop.stop({ deadline: performance.now() / 1000 + 1 });
  expect(await loop.poll_once()).toEqual([]);
});

// The engine proof does not establish that readiness transfers its preparation
// reservation or that a decision of the User bypasses this automatic caller.
test('automatic preparation transfers the claim identity, and only a present User decision skips the line', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  const starts = new AutomaticStartAdmission({ clock: () => 0 });
  Object.assign(system, { start_admission: starts });
  const prepare = vi.spyOn(starts, 'try_start');
  vi.spyOn(system, 'send').mockImplementation(async (_id, _content, sent) => {
    expect(starts.snapshots().map((entry) => entry.request.identity)).toEqual([
      sent.sender_message_id,
    ]);
    return new PromptDeliveryRefused({ refusal_reason: 'session_did_not_load' });
  });
  expect((await start_ready_worker_step(ticket.id, options)).delivery_fate).toBe('refused');
  expect(prepare).toHaveBeenCalledWith(
    {
      identity: `worker-preparation:${ticket.id}`,
      work_class: 'worker',
      destination: HOME_MACHINE_ID,
    },
    undefined,
  );
  expect(starts.snapshots()).toEqual([]);
  starts.join_line(
    { identity: 'waiting', destination: HOME_MACHINE_ID, work_class: 'supervisor' },
    { waited_for_machine: true },
  );
  expect((await start_ready_worker_step(ticket.id, options)).delivery_fate).toBe(null);
  expect(read(db, ticket.id).step_attempt?.state).toBe('queued');
  vi.mocked(system.send).mockResolvedValue(new PromptDeliveryStarted());
  // An older User decision waits for the machine. The decision of a Manager waits in it.
  db.write((tx) => {
    tx.run(
      "INSERT INTO api_operations(ticket_id,operation_id,actor_kind,actor_id,command_json,receipt_json,created_at) VALUES (?,'decision','manager','m_one','{}','{}',?)",
      [ticket.id, now],
    );
    step_attempts.add_decision_note(tx, ticket.id, { operation_id: 'decision', text: 'Go.' });
  });
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
  db.write((tx) =>
    tx.run(
      "UPDATE api_operations SET actor_kind='owner',actor_id='owner' WHERE operation_id='decision'",
    ),
  );
  const machine_present_since = (at_ms: number) =>
    db.write((tx) =>
      tx.run(
        'INSERT INTO machine_presence(machine_id,continuous_since_ms) VALUES (?,?) ON CONFLICT(machine_id) DO UPDATE SET continuous_since_ms=excluded.continuous_since_ms',
        [read(db, ticket.id).machine_id, at_ms],
      ),
    );
  // The machine was away when he decided. Its return can start much at once, so this waits.
  machine_present_since(now * 1000 + 1);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
  machine_present_since(now * 1000 - 1);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(5);
});

// Existing start cases do not hold a hand-over open across polls. Reuse their in-memory
// conversations and SQLite source to prove that a blocked hand-over keeps its Ticket's task,
// and that other Tickets stay eligible meanwhile.
test('a blocked hand-over keeps its Ticket task, and other Tickets stay eligible', async () => {
  const { db, system, options } = setup();
  const tickets = Array.from({ length: 9 }, () => create(db));
  for (const ticket of tickets) {
    await start_ready_worker_step(ticket.id, options);
    const taken = read(db, ticket.id);
    system.complete_running_turn(taken.conversation_id!);
    requeue_step(db, ticket.id, taken);
  }
  db.write((tx) => {
    for (const [index, ticket] of tickets.entries())
      tx.run('UPDATE tickets SET updated_at=? WHERE id=?', [now + index, ticket.id]);
    tx.run("UPDATE tickets SET locale='external',machine_id=? WHERE id=?", [
      ORIGINAL_MAC_MACHINE_ID,
      tickets[8]!.id,
    ]);
  });
  const start_admission = new AutomaticStartAdmission({ clock: () => 0 });
  // The other machine is away, so its Ticket waits.
  start_admission.configure_destinations((destination) => destination === HOME_MACHINE_ID);
  Object.assign(system, { start_admission });
  vi.spyOn(readiness, 'is_ready_for_worker_step').mockReturnValue(true);
  const gate = new Deferred<void>();
  // `setup` already spies on `send`: block in front of its implementation.
  const running = vi.mocked(system.send);
  const send = running.getMockImplementation()!;
  running.mockClear().mockImplementation(async (...args) => {
    await gate.promise;
    return send(...args);
  });
  const loop = mover(db, system, options);
  try {
    expect(await loop.poll_once()).toEqual([
      tickets[0]!.id,
      tickets[8]!.id,
      ...tickets.slice(1, 8).map((ticket) => ticket.id),
    ]);
    await vi.waitFor(() => expect(running).toHaveBeenCalledTimes(8));
    // All local hand-overs are in flight. Only the absent machine needs another poll.
    expect(await loop.poll_once()).toEqual([tickets[8]!.id]);
    expect(running).toHaveBeenCalledTimes(8);
    gate.resolve();
    await loop.drain();
    for (const ticket of tickets.slice(0, 8))
      expect(read(db, ticket.id).step_attempt?.state).toBe('active');
  } finally {
    gate.resolve();
    await loop.stop({ deadline: performance.now() / 1000 + 1 });
  }
});

test('the mover starts steps only with Worker readiness, and a commit wakes it', async () => {
  const { db, system, options } = setup();
  create(db);
  const base = {
    enable_worker_readiness: true,
    mover: {
      database: db,
      clock: new TestClock('2026-07-04T10:00:00+00:00'),
      conversation_system: system,
      assert_database_owned() {},
      workspace_context: { db_path: fixture_path(db), workspace_root: dirname(fixture_path(db)) },
    },
    steps: options,
  };
  expect(prepare_background_loops({ ...base, mover: null }).mover).toBeNull();
  const notices_only = prepare_background_loops({ ...base, enable_worker_readiness: false });
  expect(await notices_only.mover!.poll_once()).toEqual([]);
  await notices_only.stop({ deadline: performance.now() / 1000 + 1 });
  const loops = prepare_background_loops(base);
  const changes = new ChangeSignal();
  loops.start(60, changes);
  await new Promise((resolve) => setImmediate(resolve));
  await loops.mover!.settled();
  const next = create(db);
  changes.emit();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await loops.mover!.settled();
  expect(read(db, next.id).step_attempt?.state).toBe('active');
  await loops.stop({ deadline: performance.now() / 1000 + 1 });
  const last = create(db);
  changes.emit();
  await new Promise((resolve) => setImmediate(resolve));
  expect(read(db, last.id).step_attempt?.state).toBe('queued');
});

// Risk: a compaction during the step's turn leaves the Worker without its guide, or tells it
// twice.
test('a compaction during the step turn steers one memory notice, once', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const id = read(db, ticket.id).conversation_id!;
  const attempt_id = read(db, ticket.id).step_attempt!.attempt_id;
  db.write((tx) => {
    tx.run('UPDATE ticket_step_attempts SET turn_number=1 WHERE attempt_id=?', [attempt_id]);
    apply(tx, 'conversation_compacted', attempt_id, 1, 2, now);
  });
  const loop = mover(db, system, options);
  // A waiting step's notice goes in its next turn, so it never wakes an idle Worker.
  db.write((tx) =>
    tx.run("UPDATE ticket_step_attempts SET state='waiting' WHERE attempt_id=?", [attempt_id]),
  );
  expect(loop.send_memory_notices()).toEqual([]);
  db.write((tx) =>
    tx.run("UPDATE ticket_step_attempts SET state='active' WHERE attempt_id=?", [attempt_id]),
  );
  expect(loop.send_memory_notices()).toEqual([ticket.id]);
  await loop.drain();
  expect(system.backend_prompt_writes(id)).toHaveLength(2);
  expect(system.backend_prompt_writes(id)[1]).toMatchObject({
    mode: 'steer',
    content: expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('Your context was compacted') }),
    ]),
  });
  expect(loop.send_memory_notices()).toEqual([]);
  for (const is_backlogged of [true, false])
    db.write((tx) =>
      data.set_ticket_backlog(tx, ticket.id, { is_backlogged, principal: OWNER, now }),
    );
  expect(loop.send_memory_notices()).toEqual([]);
  await loop.stop({ deadline: performance.now() / 1000 + 1 });
});

// A stalled provider must not block loop shutdown.
test('loop stop aborts its observer immediately and retains raw start ownership past the deadline', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  const path = fixture_path(db) + '.hung-dispatcher.lock';
  const owner = acquireLock(path)!;
  let entered!: () => void;
  const sending = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const provider = new Deferred<PromptDeliveryStarted>();
  vi.spyOn(system, 'send').mockImplementation(() => {
    entered();
    return provider.promise;
  });
  const loop = mover(db, system, options);
  void loop.poll_once();
  try {
    await sending;
    const departure = read(db, ticket.id);
    const abort = vi.spyOn(AbortController.prototype, 'abort');
    const stopping = loop.stop({ deadline: performance.now() / 1000 + 0.01 });
    expect(abort).toHaveBeenCalledOnce();
    await expect(stopping).rejects.toBeInstanceOf(ShutdownDeadlineExceeded);
    expect(acquireLock(path)).toBeNull();
    let actual_done = false;
    const actual = loop.settled().then(() => {
      actual_done = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(actual_done).toBe(false);
    provider.resolve(new PromptDeliveryStarted());
    await actual;
    owner.close();
    const next = acquireLock(path);
    expect(next).not.toBeNull();
    next!.close();
    expect(read(db, ticket.id)).toMatchObject({
      conversation_id: departure.conversation_id,
      step_attempt: { attempt_id: departure.step_attempt!.attempt_id, state: 'active' },
    });
    expect(await loop.poll_once()).toEqual([]);
  } finally {
    provider.resolve(new PromptDeliveryStarted());
    await loop.stop({ deadline: performance.now() / 1000 + 1 }).catch((error: unknown) => {
      if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
    });
    await loop.settled();
    owner.close();
  }
});

// The 30 Nov Vibestack case. An approval with the ceiling at Done travelled in an opener that
// waited behind the Worker's turn. In that turn the Worker reached Done, and the conversation
// then dropped the opener because the Ticket was finished. That drop is the end of the run.
// Before that, an interrupt can return an opener or a notice that the agent took and never read.
// Neither can fail its step or be dropped as already done.
test('a dropped opener after Done leaves the claim at rest with no error or notice', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  await start_ready_worker_step(ticket.id, options);
  const opened = read(db, ticket.id);
  const opener = db.read((sql) =>
    sql.get<{ opener_message_id: string }>(
      'SELECT opener_message_id FROM ticket_step_attempts WHERE attempt_id=?',
      [opened.step_attempt!.attempt_id],
    ),
  )!.opener_message_id;
  const conversation_id = opened.conversation_id!;
  const attempt_id = opened.step_attempt!.attempt_id;
  const message = (sender_message_id: string) => ({
    content: [],
    sender_label: 'loop',
    sender_message_id,
    sent_at_unix_milliseconds: null,
    sender: null,
    recipient: null,
    recovery_references: [],
    mode: 'steer' as const,
  });
  db.write((tx) => {
    tx.run(
      "INSERT OR IGNORE INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES(?,'codex','/','full',0)",
      [conversation_id],
    );
    tx.run(
      "INSERT INTO messages(message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) VALUES(?,'ticket',?,?,'{}','{}','sending','taken')",
      [opener, ticket.id, conversation_id],
    );
    settle_message(tx, conversation_id, new PromptEventPayload(message(opener)));
    apply(tx, 'attempt_started', attempt_id, 1, now);
    settle_message(
      tx,
      conversation_id,
      new PromptDeliveryUncertainEventPayload({ ...message(opener), failure_detail: null }),
    );
    expect(pre_dispatch_validate(tx, opener, now)).toBeNull();
    expect(pre_dispatch_validate(tx, 'notice_taken', now)).toBe('notice_needs_ended');
    tx.run("INSERT INTO conversation_events VALUES(?,900,'prompt',?,0)", [
      conversation_id,
      JSON.stringify({ sender_message_id: 'notice_taken' }),
    ]);
    // Risk: without the name of its index, this search reads every prompt of the home and holds up
    // each save. Gap: a small test database answers at once either way.
    const plans: string[] = [];
    const watched: TransactionSql = {
      ...tx,
      get<Row>(query: string, parameters?: SqlParameters): Row | undefined {
        for (const { detail } of tx.all<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${query}`,
          parameters,
        ))
          if (detail.includes('conversation_events')) plans.push(detail);
        return tx.get<Row>(query, parameters);
      },
    };
    expect(pre_dispatch_validate(watched, 'notice_taken', now)).toBeNull();
    expect(plans).toEqual([expect.stringContaining('INDEX conversation_owner_sender_message')]);
  });
  expect(read(db, ticket.id).step_attempt).toMatchObject({ attempt_id, state: 'active' });
  advance(db, opened);
  expect(read(db, ticket.id).stage).toBe('done');
  db.write((tx) =>
    settle_message(
      tx,
      opened.conversation_id!,
      new PromptDiscardedEventPayload({
        content: [],
        sender_label: 'loop',
        sender_message_id: opener,
        sent_at_unix_milliseconds: null,
        sender: null,
        recipient: null,
        recovery_references: [],
        suppression_reason: 'need_ended',
        withdrawn_for_edit: false,
      }),
    ),
  );
  expect(read(db, ticket.id).step_attempt).toBeNull();
  expect(
    db.read((sql) =>
      sql.all("SELECT 1 FROM needs WHERE ticket_id=? AND kind='error_alert'", [ticket.id]),
    ),
  ).toEqual([]);

  // Safe fixed causes on initial start, paired resumed start, and uncertain delivery (zero feedback),
  // plus negative controls with sensitive markers and no restart loop.
  const { OUTPUT_LINE_LIMIT_REASON, RESUME_OPTION_UNSUPPORTED_REASON } =
    await import('../conversation/backends/safe_failures.ts');
  const { PromptDeliveryRefusedEventPayload } = await import('../conversation/events.ts');
  const { ticket_detail } = await import('../tickets/views.ts');
  const { workspace_ticket } = await import('../tickets/workspace/views.ts');
  const { is_ready_for_worker_step } = await import('../runtime/worker_step_readiness.ts');
  const OWNER = { kind: 'owner', id: 'owner' } as const;

  const settle_case = (
    ticket_id: string,
    kind: 'refused' | 'uncertain',
    detail: string | null,
    options_case: { paired?: boolean; resume?: boolean; no_feedback?: boolean } = {},
  ) => {
    let opener_id = '';
    const conv_id = `conv_${ticket_id}`;
    const open = read(db, ticket_id).step_attempt!;
    db.write((tx) => {
      if (options_case.paired) {
        const row = tx.get<{ stage: string; workflow_json: string }>(
          'SELECT stage,workflow_json FROM tickets WHERE id=?',
          [ticket_id],
        )!;
        const wf = JSON.parse(row.workflow_json) as {
          stages: { id: string; ownership_mode: string }[];
        };
        for (const s of wf.stages) if (s.id === row.stage) s.ownership_mode = 'user';
        tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [JSON.stringify(wf), ticket_id]);
      }
      if (options_case.no_feedback)
        tx.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE attempt_id=?", [
          open.attempt_id,
        ]);
      tx.run(
        "INSERT OR IGNORE INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES(?,'codex','/','full',0)",
        [conv_id],
      );
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conv_id, ticket_id]);
      if (options_case.resume)
        tx.run(
          "UPDATE ticket_step_attempts SET resume_count=1,resume_reason='interrupted' WHERE attempt_id=?",
          [open.attempt_id],
        );
      const started = apply(tx, 'start_step', ticket_id, { readiness_check: () => true, now });
      opener_id = started!.opener_message_id;
      apply(tx, 'opener_dispatched', started!.attempt_id, now);
      tx.run(
        "INSERT INTO messages(message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) VALUES(?,'ticket',?,?,'{}','{}','sending','a1')",
        [opener_id, ticket_id, conv_id],
      );
      const event =
        kind === 'refused'
          ? new PromptDeliveryRefusedEventPayload({
              ...message(opener_id),
              refusal_reason: 'backend_did_not_start',
              refusal_detail: detail,
            })
          : new PromptDeliveryUncertainEventPayload({
              ...message(opener_id),
              failure_detail: detail,
            });
      tx.run('INSERT INTO conversation_events VALUES(?,1,?,?,0)', [
        conv_id,
        event.kind,
        JSON.stringify(event),
      ]);
      settle_message(tx, conv_id, event);
    });
    const current = read(db, ticket_id);
    return db.read((sql) => ({
      detail: ticket_detail(sql, ticket_id, now, OWNER),
      workspace: workspace_ticket(sql, ticket_id, OWNER),
      ready: is_ready_for_worker_step(sql, current, { worker_type_definition: current.workflow }),
      alerts: sql.all<{ summary: string }>(
        "SELECT summary FROM needs WHERE ticket_id=? AND kind='error_alert'",
        [ticket_id],
      ),
    }));
  };

  // Initial start overflow and unsupported resume option surface fixed causes with no restart loop.
  const t_overflow = create_ticket(db);
  const r_overflow = settle_case(t_overflow.id, 'refused', OUTPUT_LINE_LIMIT_REASON);
  expect(r_overflow.detail.worker_error_reason).toBe(
    `could not start (output_line_limit): ${OUTPUT_LINE_LIMIT_REASON}`,
  );
  expect(r_overflow.detail.worker_error_detail).toBeUndefined();
  expect(r_overflow.ready).toBe(false);

  const t_unsupported = create_ticket(db);
  const r_unsupported = settle_case(t_unsupported.id, 'refused', RESUME_OPTION_UNSUPPORTED_REASON);
  expect(r_unsupported.detail.worker_error_reason).toBe(
    `could not start (resume_option_unsupported): ${RESUME_OPTION_UNSUPPORTED_REASON}`,
  );
  expect(r_unsupported.ready).toBe(false);

  // Negative control: other start errors, also ones close to a trusted sentence, never reach the
  // Ticket or its alert. The previous wording of the line limit is such a sentence too.
  for (const text of [
    'raw crash SENSITIVE_START_MARKER',
    `${OUTPUT_LINE_LIMIT_REASON} token=SENSITIVE_START_MARKER`,
    `/home/SENSITIVE_START_MARKER: ${OUTPUT_LINE_LIMIT_REASON}`,
    OUTPUT_LINE_LIMIT_REASON.replace('Regular Staff', 'Panels'),
    'Git is missing on SENSITIVE_START_MARKER.',
  ]) {
    const r_neg_start = settle_case(create_ticket(db).id, 'refused', text);
    expect(r_neg_start.detail.worker_error_reason).toBe('could not start (backend_did_not_start)');
    expect(r_neg_start.detail.worker_error_detail).toBeUndefined();
    expect(r_neg_start.alerts).toHaveLength(1);
    expect(JSON.stringify(r_neg_start)).not.toMatch(/SENSITIVE_START_MARKER|line limit/);
  }

  // Each cause that a person can cure passes alone: not the text around it, and with the machine.
  const { GIT_MISSING, github_not_connected, github_no_access } =
    await import('../ticket_workspaces/start_failures.ts');
  for (const [cause, sentence] of [
    ['model_required', 'Choose a model first'],
    ['git_missing', GIT_MISSING],
    ['github_no_access', github_no_access('acorn-books/shop', 'mira')],
  ]) {
    const curable = create_ticket(db);
    const { name } = db.read((sql) => read_machine(sql, curable.machine_id));
    const r_curable = settle_case(
      curable.id,
      'refused',
      `Ticket worktree unavailable: ${sentence} SENSITIVE_START_MARKER`,
    );
    const reason = `could not start (${cause}): ${sentence.replace('this machine', name)}`;
    expect(r_curable.detail.worker_error_reason).toBe(reason);
    expect(r_curable.alerts[0]?.summary).toContain(reason);
    expect(JSON.stringify(r_curable)).not.toContain('SENSITIVE_START_MARKER');
  }

  // Without a GitHub sign-in the step fails for nobody: it waits, and the sign-in starts it.
  const signed_out = create_ticket(db);
  const r_signed_out = settle_case(
    signed_out.id,
    'refused',
    `fatal: ${github_not_connected('acorn-books/shop')}`,
  );
  expect(read(db, signed_out.id).step_attempt?.state).toBe('queued');
  expect(r_signed_out.alerts).toEqual([]);

  // Paired resumed start preserves recognized overflow and blocks sensitive marker.
  const t_paired = create_ticket(db);
  const r_paired = settle_case(t_paired.id, 'refused', OUTPUT_LINE_LIMIT_REASON, {
    paired: true,
    resume: true,
  });
  expect(r_paired.detail.worker_error_reason).toBe(
    `the resume opener was refused (backend_did_not_start): ${OUTPUT_LINE_LIMIT_REASON}`,
  );
  expect(r_paired.ready).toBe(false);

  const t_paired_neg = create_ticket(db);
  const r_paired_neg = settle_case(t_paired_neg.id, 'refused', 'SENSITIVE_PAIRED_MARKER', {
    paired: true,
    resume: true,
  });
  expect(r_paired_neg.detail.worker_error_reason).toBe(
    'the resume opener was refused (backend_did_not_start)',
  );
  expect(JSON.stringify(r_paired_neg)).not.toContain('SENSITIVE_PAIRED_MARKER');

  // Uncertain delivery with ZERO decision feedback keeps exact "delivery uncertain" AND carries
  // worker_error_detail ONLY when recognized.
  const t_uncertain = create_ticket(db);
  const r_uncertain = settle_case(t_uncertain.id, 'uncertain', OUTPUT_LINE_LIMIT_REASON, {
    no_feedback: true,
  });
  expect(r_uncertain.detail.worker_error_reason).toBe('delivery uncertain');
  expect(r_uncertain.detail.worker_error_detail).toBe(OUTPUT_LINE_LIMIT_REASON);
  expect(r_uncertain.workspace).toMatchObject({
    worker_error_reason: 'delivery uncertain',
    worker_error_detail: OUTPUT_LINE_LIMIT_REASON,
    unresolved_decision_feedback: [],
  });
  expect(r_uncertain.alerts[0]?.summary).toContain('delivery uncertain');
  expect(r_uncertain.alerts[0]?.summary).toContain(OUTPUT_LINE_LIMIT_REASON);
  expect(r_uncertain.ready).toBe(false);

  const t_uncertain_neg = create_ticket(db);
  const r_uncertain_neg = settle_case(
    t_uncertain_neg.id,
    'uncertain',
    'SENSITIVE_UNCERTAIN_MARKER',
  );
  expect(r_uncertain_neg.detail.worker_error_reason).toBe('delivery uncertain');
  expect(r_uncertain_neg.detail.worker_error_detail).toBeUndefined();
  expect('worker_error_detail' in r_uncertain_neg.workspace).toBe(false);
  expect(JSON.stringify(r_uncertain_neg)).not.toContain('SENSITIVE_UNCERTAIN_MARKER');
  void system;

  // A Stop refused the opener before a machine fetched it. The step waits, as after a Stop of its
  // turn, and Regular Staff does not send it again.
  const stopped = create_ticket(db);
  await start_ready_worker_step(stopped.id, options);
  const attempt = read(db, stopped.id).step_attempt!;
  db.write((tx) =>
    settle_submission(
      tx,
      worker_step_message_id_for_attempt(stopped.id, attempt.attempt_id),
      'refused',
      now,
      'stopped_before_delivery',
    ),
  );
  expect(read(db, stopped.id).step_attempt).toMatchObject({
    attempt_id: attempt.attempt_id,
    state: 'waiting',
  });
});

// Gap: a saved upload token is not delivery. This reuses the existing Worker prompt fixture,
// streams video and binary bytes, pins the accepted decision beyond TTL, then reads the actual prompt files.
test('an attachment-only send-back retains streamed files through refusal, TTL, and a fresh Worker retry', async () => {
  const { AttachmentUploadService } = await import('../conversation/attachment_uploads/service.ts');
  const { readFileSync } = await import('node:fs');
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  let upload_now = now;
  const uploads = new AttachmentUploadService(db, fixture_path(db), {
    now: () => upload_now,
    disk_free_bytes: () => 20 * 1024 ** 3,
  });
  const files = {
    ...options,
    message_files: new ConversationMessageFiles(fixture_path(db)),
    upload_service: uploads,
  };
  await start_ready_worker_step(ticket.id, files);
  const id = read(db, ticket.id).conversation_id!;
  system.complete_running_turn(id);
  const proposed = propose(db, read(db, ticket.id), 'Revise the attachment surface.');
  const { create_video_fixture } = await import('../conversation/testing/video_fixture.ts');
  const video = create_video_fixture(dirname(fixture_path(db)));
  const expected = new Map([
    ['proof.mp4', readFileSync(video)],
    ['proof.bin', Buffer.from([0, 255, 7, 6, 5])],
  ]);
  const refs: { piece: 'attachment_upload'; upload_id: string }[] = [];
  for (const [filename, bytes] of expected) {
    const upload = uploads.reserve(OWNER, {
      destination: { kind: 'ticket', id: ticket.id, expected_conversation_id: id },
      filename,
      byte_count: bytes.length,
    });
    await uploads.transfer(
      upload.upload_id,
      (async function* () {
        yield bytes;
      })(),
    );
    refs.push({ piece: 'attachment_upload', upload_id: upload.upload_id });
  }
  const command = {
    decision: 'send_back',
    field: 'what_changes',
    proposal_id: proposed.proposal_id,
    message: '',
    attachments: refs,
  };
  const first = db.write((tx) =>
    apply_decision(tx, ticket.id, 'op-streams', command, OWNER, now, uploads),
  );
  expect(first.receipt?.outcome).toBe('applied');
  expect(read(db, ticket.id).pending_proposal).toBeNull();
  expect(
    db.write((tx) => apply_decision(tx, ticket.id, 'op-streams', command, OWNER, now, uploads)),
  ).toEqual(first);
  // An agent can send a file of a note too.
  const sent_by = (uploader: Principal) =>
    db.write((tx) =>
      tx.run('UPDATE conversation_video_uploads SET uploader=? WHERE filename=?', [
        JSON.stringify(uploader),
        'proof.bin',
      ]),
    );
  sent_by(CHIEF);
  // The Worker's start takes the upload, so the old proposal keeps its own copy first.
  expect((await start_ready_worker_step(ticket.id, files)).started).toBe(false);
  // A restart before the save leaves the copies due for the next mover.
  await copy_sent_back_files(
    db,
    fixture_path(db),
    uploads,
    ticket.id,
    () => now,
    async () => {},
  );
  expect(db.read(tickets_with_copies_due)).toEqual([ticket.id]);
  const restarted = mover(db, system, files);
  await restarted.poll_once();
  await restarted.drain();
  expect(db.read(tickets_with_copies_due)).toEqual([]);
  sent_by(OWNER);
  const { note_files } = read(db, ticket.id).field_approvals.what_changes!.sent_back!;
  expect(note_files!.map((file) => file.name)).toEqual([...expected].map(([name]) => name));
  for (const [i, [, bytes]] of [...expected].entries()) {
    const stored = note_files![i]!.address.split('/').at(-2)!;
    const copy = db.read((sql) => read_filed_file(sql, fixture_path(db), ticket.id, stored));
    expect(readFileSync((copy as { file: string }).file)).toEqual(bytes);
    // The home knows whose file it is.
    const agents = [
      { kind: 'ticket', id: ticket.id },
      ...(i === 1 ? [{ kind: 'chief', id: '' }] : []),
    ];
    expect(db.read((sql) => copy_writers(sql, { kind: 'ticket', id: ticket.id }, stored))).toEqual(
      expect.arrayContaining(agents),
    );
    expect(
      db.read((sql) => sql.all('SELECT writer FROM file_writers WHERE content_id=?', [stored])),
    ).toHaveLength(i);
  }
  system.arm_backend_write_failure(id);
  const refused = await start_ready_worker_step(ticket.id, files);
  expect(refused.delivery_fate).toBe('refused');
  for (const ref of refs) {
    const retained = db.read((sql) =>
      sql.get<{ state: string; sender_message_id: string; conversation_id: null }>(
        'SELECT state,sender_message_id,conversation_id FROM conversation_video_uploads WHERE upload_id=?',
        [ref.upload_id],
      ),
    );
    expect(retained).toEqual({
      state: 'admitted',
      sender_message_id: 'decision-upload:op-streams',
      conversation_id: null,
    });
  }
  upload_now += 48 * 60 * 60;
  uploads.recover_and_cleanup();
  for (const ref of refs) expect(uploads.status(ref.upload_id).state).toBe('admitted');
  await restart_worker(system, db, OWNER, ticket.id, { now: () => now });
  await start_ready_worker_step(ticket.id, files);
  const retried_id = read(db, ticket.id).conversation_id!;
  expect(retried_id).not.toBe(id);
  const prompt = system.backend_prompt_writes(retried_id).at(-1)!;
  expect(prompt.text).toContain(
    `User sent back the What Changes proposal #${proposed.proposal_id}`,
  );
  for (const [filename, bytes] of expected) {
    const piece = prompt.content.find(
      (piece) => 'file_name' in piece && piece.file_name === filename,
    )!;
    expect(piece).toBeDefined();
    if (!('stored_file_id' in piece))
      throw new Error('Worker prompt omitted the managed file reference');
    expect(readFileSync(files.message_files.path_of(retried_id, piece.stored_file_id))).toEqual(
      bytes,
    );
  }
  for (const ref of refs) expect(uploads.status(ref.upload_id).state).toBe('linked');
});

// Gap: the reference system proves claim rules but cannot hold a native receipt.
// Reuse the real-record/scripted-process fixture to race kickoff with a correction.
test('a kickoff racing a steer shares admission order without releasing its claim at acceptance', async () => {
  const f = core_setup({ behavior: { barrier: 'kickoff' } });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: dirname(f.database_path),
  });
  const ticket = create(f.database);
  const options = {
    connect_database: () => f.database,
    conversation_system: f.core,
    worker_type_registry: configured_worker_type_registry(),
    now: () => now,
  };
  let finished = false;
  const kickoff = start_ready_worker_step(ticket.id, options).then((result) => {
    finished = true;
    return result;
  });
  const child = await f.child;
  await child.wait_for_barrier('kickoff');
  const accepted = new Deferred<void>();
  const correction = send_message(
    f.core,
    f.database,
    new TestClock(new Date(now * 1000).toISOString()),
    { principal: OWNER, conversationId: null },
    { kind: 'ticket', id: ticket.id },
    'correction',
    'steer',
    {
      sender_message_id: 'correction',
      recording_receipt: {
        sender_id: '',
        submission_id: 'correction',
        admitted: () => accepted.resolve(),
      },
    },
  );
  try {
    await accepted.promise;
    expect(finished).toBe(false);
    expect(read(f.database, ticket.id).step_attempt?.state).toBe('active');
    expect(
      f.database
        .read((sql) =>
          sql.all<{ payload: string }>('SELECT payload FROM messages ORDER BY message_order'),
        )
        .map((row) => JSON.parse(row.payload).sender_message_id),
    ).toEqual([expect.stringMatching(/^worker_step_message_/), 'correction']);
    expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
    await child.release('kickoff');
    expect((await kickoff).started).toBe(true);
    await correction;
    expect((await child.inspect()).calls.filter((call) => call.command === 'steer')).toMatchObject([
      { arguments: { sender_content: [{ piece: 'text', text: 'correction' }] } },
    ]);
  } finally {
    await child.release('kickoff');
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Gap: an ordinary send to a Done Ticket must retain its transcript and backend cursor
// when the previous child is gone. Reuse the Worker and scripted child fixtures.
test('a message to a Done Ticket resumes its existing Worker session', async () => {
  const f = core_setup({ core: { idle_child_stop_after_seconds: 0 } });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: dirname(f.database_path),
  });
  const db = f.database;
  const ticket = create(db);
  try {
    expect(
      (
        await start_ready_worker_step(ticket.id, {
          connect_database: () => db,
          conversation_system: f.core,
          worker_type_registry: configured_worker_type_registry(),
          now: () => now,
        })
      ).started,
    ).toBe(true);
    const id = read(db, ticket.id).conversation_id!;
    const child = await f.child;
    await child.emit(new VendorSessionCursorRebound({ vendor_session_cursor: 'same-session' }));
    await child.finish();
    await vi.waitFor(async () => expect(await f.core.is_running(id)).toBe(false));
    await f.core.sweep_idle_children();
    await f.core.wait_until_quiescent();

    db.write((tx) => {
      tx.run(
        "UPDATE tickets SET stage='done',stage_reviewers='{}',ceiling='done',ceiling_holder=json_object('kind','owner','id','owner'),pending_proposal=NULL,done_at=? WHERE id=?",
        [now, ticket.id],
      );
    });
    const later = now + RETENTION_SECONDS + 1;
    const sent = await send_message(
      f.core,
      db,
      new TestClock(new Date(later * 1000).toISOString()),
      { principal: OWNER, conversationId: null },
      { kind: 'ticket', id: ticket.id },
      'follow up',
      'queue',
      { sender_message_id: 'follow-up' },
    );
    expect(sent.conversation_id).toBe(id);
    expect(read(db, ticket.id)).toMatchObject({ stage: 'done', conversation_id: id });
    expect(db.read((sql) => read_workspace_states_for_tickets(sql, [ticket.id]))[0]?.done_at).toBe(
      now,
    );
    expect(f.children).toHaveLength(2);
    expect((await f.children[1]!.inspect()).calls).toContainEqual(
      expect.objectContaining({
        command: 'start',
        arguments: expect.objectContaining({ vendor_session_cursor: 'same-session' }),
      }),
    );
    const prompts = f.store.read_events_after(id, 0).filter((row) => row.kind === 'prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.payload).toMatchObject({ sender_message_id: 'follow-up' });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
