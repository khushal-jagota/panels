import { read_cancellations } from '../cancellations.ts';
import { PROTOCOL_VERSION } from '../../execution_configuration.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { expect, test, vi } from 'vitest';
import { setup } from '../../tests/conversation_core_fixture.ts';
import { SignalPublicationCoordinator } from '../publication/coordinator.ts';
import * as persistence from '../publication/persistence.ts';
import { InboxStore } from '../../executor/data/inbox.ts';
import { FileStaging } from '../../executor/home_files.ts';
import { PlannerError } from '../../core/contracts.ts';
import { as_object } from '../../executor/protocol.ts';
import {
  AgentMessageDelta,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  ModelThinkingHappened,
  ToolCallProgress,
  BackendPromptAccepted,
  RetainedBackendRun,
  TurnEnded,
} from '../backends/contracts.ts';
import type { WireValue } from '../../executor/contracts.ts';
import { text_message_content } from '../message_content.ts';
import { Deferred } from '../../core/deferred.ts';
import { ScriptedMachine } from '../testing/scripted_machine.ts';
import { retained_open_runs } from './remote.ts';
import {
  for_every_built_in_backend,
  registry_of_factories,
} from '../../drivers/testing/registry.ts';
import { PromptDeliveryInjected, PromptDeliveryStarted } from '../contracts.ts';

// An acknowledgement must wait for receipt and steer settlement, then recheck its exact source.
test('remote prompt acceptance releases only the matching live source after its barriers', async () => {
  let now = 100;
  let owned = true;
  const f = setup({
    behavior: { barrier: 'receipt' },
    core: {
      monotonic_now: () => now,
      require_runtime_ownership: () => {
        if (!owned) throw new Error('Runtime ownership revoked');
      },
    },
  });
  const reference = {
    conversation_id: 'core',
    executor_incarnation: 'remote',
    child_id: 'original',
  };
  let acknowledgement: Promise<void> | undefined;
  let child: Awaited<typeof f.child> | undefined;
  const steering = new Deferred<void>();
  const detach_entered = new Deferred<void>();
  const detach_released = new Deferred<void>();
  let closing: Promise<void> | undefined;
  try {
    await f.start();
    expect(
      f.core.start_admission.try_start(await f.core.automatic_start_request('sender', 'core')),
    ).toBe(true);
    const sent = f.send();
    child = await f.child;
    await child.wait_for_barrier('receipt');
    const state = f.core.conversations.get('core')!;
    const token = state.reserved_turn!.token;
    state.retained_child_reference = reference;
    await f.core.confirm_remote_prompt_accepted({ ...reference, child_id: 'stale' }, token);
    await f.core.confirm_remote_prompt_accepted(reference, {
      ...token,
      turn_number: token.turn_number + 1,
    });
    const bindings = () =>
      f.database.read((sql) => sql.all('SELECT identity FROM automatic_start_bindings'));
    expect(bindings()).toEqual([{ identity: 'sender' }]);
    let accepted = false;
    acknowledgement = f.core.confirm_remote_prompt_accepted(reference, token).then(() => {
      accepted = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(accepted).toBe(false);
    const replacement = { ...reference, child_id: 'replacement' };
    state.retained_child_reference = replacement;
    await child.release('receipt');
    await sent;
    await acknowledgement;
    expect(bindings()).toEqual([{ identity: 'sender' }]);
    state.steer_settlements.add(steering);
    accepted = false;
    acknowledgement = f.core.confirm_remote_prompt_accepted(replacement, token).then(() => {
      accepted = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(accepted).toBe(false);
    expect(bindings()).toEqual([{ identity: 'sender' }]);
    const final_source = { ...replacement, child_id: 'final-source' };
    state.retained_child_reference = final_source;
    now = 101;
    state.steer_settlements.delete(steering);
    steering.resolve();
    await acknowledgement;
    expect(bindings()).toEqual([{ identity: 'sender' }]);
    const detach = child.detach.bind(child);
    vi.spyOn(child, 'detach').mockImplementation(async () => {
      detach_entered.resolve();
      await detach_released.promise;
      await detach();
    });
    closing = f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
    await detach_entered.promise;
    expect(f.core.shutting_down).toBe(true);
    expect(state.closing).toBe(true);
    expect(() => f.core.conversation_state('core')).toThrow('runtime is shut down');
    await expect(f.core.acquire_after_steers(state)).rejects.toMatchObject({ name: 'AbortError' });
    await f.core.confirm_remote_prompt_accepted(replacement, token);
    await f.core.confirm_remote_prompt_accepted(final_source, {
      ...token,
      turn_number: token.turn_number + 1,
    });
    expect(bindings()).toEqual([{ identity: 'sender' }]);
    await f.core.confirm_remote_prompt_accepted(final_source, token);
    expect(bindings()).toEqual([]);
    expect(f.core.start_admission.snapshots()).toEqual([]);
    detach_released.resolve();
    await closing;
    owned = false;
    await expect(f.core.confirm_remote_prompt_accepted(final_source, token)).rejects.toThrow(
      'Runtime ownership revoked',
    );
  } finally {
    steering.resolve();
    const state = f.core.conversations.get('core');
    state?.steer_settlements.delete(steering);
    await child?.release('receipt').catch(() => {});
    await acknowledgement;
    detach_released.resolve();
    await closing;
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

test('retained-run admission drops explicit rejections and propagates programming errors', () => {
  const run = new RetainedBackendRun({
    reference: { conversation_id: 'remote', executor_incarnation: 'synthetic', child_id: 'child' },
    turn: { conversation_id: 'remote', turn_number: Number.MAX_SAFE_INTEGER + 1 },
    delivery_uncertain: false,
    retirement_confirmed: false,
  });
  const factory = Object.assign(
    () => {
      throw new Error('No child starts in admission');
    },
    {
      recover: () => null,
      retained_runs: () => [run],
    },
  );
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(retained_open_runs([factory]).size).toBe(0);
    Reflect.set(run, 'turn', undefined);
    expect(() => retained_open_runs([factory])).toThrow(TypeError);
  } finally {
    diagnostic.mockRestore();
  }
});

// Risk: a start that skips closed runs forgets work that an update must wait for, or the next use of
// a skipped conversation misses its saved run.
async function expect_closed_runs_to_wait_for_their_next_use(): Promise<void> {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const first = setup();
  const with_work = ['background', 'queued', 'stop-unproven', 'stopping', 'uncertain'];
  first.database.write((tx) => {
    for (const id of ['core', 'proven', ...with_work])
      tx.run(
        `INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at)
          VALUES(?,'codex','model','/synthetic','full',0)`,
        [id],
      );
    tx.run(
      "INSERT INTO conversation_lifecycle_facts VALUES('core','turn','3',3,'turn','completed',NULL)",
    );
    for (const [id, state] of [
      ['queued', 'waiting'],
      ['uncertain', 'uncertain'],
      ['proven', 'delivered'],
    ])
      tx.run(
        `INSERT INTO messages (message_id,conversation_id,recipient_kind,recipient_id,target,state,queue_order,attempt_id,payload)
          VALUES('sent',?,'conversation',?,'{}',?,1,'attempt',?)`,
        [id, id, state, JSON.stringify({ text: 'Synthetic' })],
      );
    for (const [id, outcome] of [
      ['stop-unproven', 'uncertain'],
      ['proven', 'succeeded'],
    ]) {
      tx.run(
        `INSERT INTO conversation_turn_cancellations
          (id,conversation_id,turn_number,child_id,operation,reason,requested_at_ms,outcome)
          VALUES(?,?,3,'gone','cancel','explicit_interrupt',1,?)`,
        [`stop-${id}`, id, outcome],
      );
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES(?,'attempt','cancel:3',3,'cancel','unknown',?)",
        [id, `stop-${id}`],
      );
    }
    tx.run(
      "INSERT INTO conversation_background_tasks VALUES('background','task','Synthetic task')",
    );
  });
  const reference = (conversation_id: string) => ({
    conversation_id,
    executor_incarnation: 'earlier',
    child_id: `child-${conversation_id}`,
  });
  const closed = ['core', 'proven', ...with_work].map(
    (conversation_id) =>
      new RetainedBackendRun({
        reference: reference(conversation_id),
        turn: { conversation_id, turn_number: 3 },
        delivery_uncertain: false,
        retirement_confirmed: conversation_id !== 'stopping',
        stop_requested: conversation_id === 'stopping',
      }),
  );
  const scripted = ScriptedMachine.prototype.factory;
  vi.spyOn(ScriptedMachine.prototype, 'factory').mockImplementation(function (
    this: ScriptedMachine,
    create,
  ) {
    const factory = scripted.call(this, create);
    const started = factory.retained_runs;
    return Object.assign(factory, {
      retained_runs: () => {
        const runs = started();
        const taken = new Set(runs.map((run) => run.reference.conversation_id));
        return [...runs, ...closed.filter((run) => !taken.has(run.reference.conversation_id))];
      },
    });
  });
  const f = setup({ restart_of: first.database, binds_session_cursor: true });
  try {
    expect([...f.core.conversations.keys()].sort()).toEqual(with_work);
    expect(f.core.has_pending_update_sends()).toBe(true);
    expect(f.core.update_interrupted_work()).not.toEqual([]);
    expect(f.core.conversations.get('stop-unproven')!.stop_hold).toEqual({ interrupted_turn: 3 });
    expect(f.core.conversations.get('stopping')).toMatchObject({
      retained_child_reference: reference('stopping'),
      child_is_quarantined: true,
    });
    for (const id of ['core', 'proven'])
      expect(f.core.conversation_state(id)).toMatchObject({
        last_ended_turn_token: { conversation_id: id, turn_number: 3 },
        retained_child_reference: null,
        child_is_quarantined: false,
        stop_hold: null,
        running_turn: null,
      });
    expect(await f.send()).toBeInstanceOf(PromptDeliveryStarted);
    expect(f.core.runtime_turn('core')).not.toBeNull();
    await f.core.kill('core');
    expect(f.core.runtime_turn('core')).toBeNull();
    expect(await f.send('two', 'second')).toBeInstanceOf(PromptDeliveryStarted);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
    await first.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
}

// Risk: the Mac still holds a current run for a conversation saved on a driver this build
// lacks (Hermes), and the core, built at startup, throws while adopting it. Gap: every other
// retained-run test adopts a run whose conversation is on a live backend.
test('a retained run on a backend this build lacks is left unrecovered, not a startup crash', async () => {
  const first = setup();
  first.database.write((tx) =>
    tx.run(
      `INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at)
        VALUES('stored-hermes','hermes','model','/synthetic','full',0)`,
    ),
  );
  const recover = vi.fn(() => null);
  const remote = Object.assign(
    () => {
      throw new Error('No child starts in adoption');
    },
    {
      recover,
      retained_runs: () => [
        new RetainedBackendRun({
          reference: {
            conversation_id: 'stored-hermes',
            executor_incarnation: 'mac',
            child_id: 'c',
          },
          turn: { conversation_id: 'stored-hermes', turn_number: 1 },
          delivery_uncertain: false,
          retirement_confirmed: false,
          incarnation_current: true,
        }),
      ],
    },
  );
  const f = setup({
    restart_of: first.database,
    core: { backend_registry: registry_of_factories(for_every_built_in_backend(() => remote)) },
  });
  try {
    const state = f.core.conversations.get('stored-hermes')!;
    expect(state.child).toBeNull();
    expect(recover).not.toHaveBeenCalled();
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
    await first.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
  await expect_closed_runs_to_wait_for_their_next_use();
});

// The SQL-only inbox proof cannot detect predictions or a global Signal batch
// that escapes before a permanent refusal receipt commits through the real core.
test('a refused remote take restores runtime before the global finalizer and publishes no event', async () => {
  let producer: SignalPublicationCoordinator | undefined;
  let batches = 0,
    published = 0;
  const f = setup({
    database: { commitSteps: [(tx) => producer?.finalize_signal(tx)] },
    core: {
      save_attempt: (id, work, mutations) => producer!.save_attempt(id, work, mutations),
      publish_event: () => {
        published++;
      },
    },
  });
  producer = new SignalPublicationCoordinator({
    database: f.database,
    require_runtime_ownership: () => {},
  });
  producer.bind_runtime((id) => f.core.runtime_turn(id));
  producer.initialize();
  const attachment = producer.attach_signal_publication({
    install: () => {},
    participate: () => {
      batches++;
    },
    unavailable: () => {},
  });
  const identity = {
    executor_incarnation: 'remote',
    protocol_version: 22,
    spool_format_version: 5,
    application_revision: 'fixture',
    connection_generation: 0,
  };
  f.database.write((tx) =>
    tx.run('INSERT INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      identity.executor_incarnation,
    ]),
  );
  try {
    await f.start();
    expect(
      f.core.start_admission.try_start(await f.core.automatic_start_request('sender', 'core')),
    ).toBe(true);
    await f.send();
    const running = f.core.runtime_turn('core')!;
    const snapshot = () => ({
      ...f.database.read((sql) => ({
        cursor: persistence.cursor(sql),
        events: sql.all('SELECT * FROM conversation_events ORDER BY sequence'),
      })),
      facts: f.store.lifecycle_facts('core'),
    });
    const before = snapshot();
    const before_publications = { batches, published };
    const envelope: WireValue<'QueuedEnvelope'> = {
      conversation_id: 'core',
      sender_id: 'sender',
      submission_id: 'refused-end',
      sequence: 1,
      kind: 'backend_event',
      payload: {},
      file_dependencies: [],
    };
    const inbox = new InboxStore(
      f.database,
      new FileStaging(f.database_path, ORIGINAL_MAC_MACHINE_ID),
    );
    const result = await f.core.take_backend_event(
      running.token,
      new TurnEnded({ ending: 'completed' }),
      {
        in_commit: (tx, take) => {
          const [receipt, taken] = inbox.accept_in_transaction(
            tx,
            envelope,
            () => {
              take();
              throw new PlannerError('validation', 'permanent refusal');
            },
            100,
            { identity },
          );
          return { result: as_object(receipt, 'AcceptanceReceipt'), taken, written: [] };
        },
      },
    );
    expect(result.taken).toBe(false);
    expect(result.result.disposition).toBe('refused');
    expect(f.core.start_admission.snapshots()).toEqual([]);
    expect(f.database.read((sql) => sql.all('SELECT * FROM automatic_start_bindings'))).toEqual([]);
    expect(f.core.runtime_turn('core')).toBe(running);
    expect(snapshot()).toEqual(before);
    expect(f.database.read((sql) => sql.all('SELECT * FROM signal_publication_dirty'))).toEqual([]);
    expect({ batches, published }).toEqual(before_publications);
    expect(
      f.database.read((sql) =>
        sql.get<{ disposition: string }>('SELECT disposition FROM machine_inbox_positions'),
      )?.disposition,
    ).toBe('refused');
  } finally {
    attachment.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

// A cancelled inbox wait must leave no queued lock owner that blocks the retry.
test('a remote event that times out behind earlier work leaves the retry its lock', async () => {
  const f = setup();
  try {
    await f.start();
    await f.send();
    const state = f.core.conversations.get('core')!,
      token = state.running_turn!.token;
    const release = await state.lock.acquire();
    try {
      await expect(
        f.core.take_backend_event(token, new TurnEnded({ ending: 'completed' }), {
          retry_later_at: performance.now() / 1000 - 1,
        }),
      ).rejects.toMatchObject({ code: 'retry_later' });
      expect(f.core.runtime_turn('core')?.token).toEqual(token);
    } finally {
      release();
    }
    const accepted = await f.core.take_backend_event(token, new TurnEnded({ ending: 'completed' }));
    expect(accepted.taken).toBe(true);
    expect(f.core.runtime_turn('core')).toBeNull();
    expect(
      f.store.read_events_after('core', 0).filter((row) => row.kind === 'turn_ended'),
    ).toHaveLength(1);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

// Reuse the existing real core/record/process fixture; hold only its native reply.
// Earlier receipt tests do not kill a retained agent while it holds an unanswered prompt.
test('kill during an unanswered prompt keeps its result unknown after a late successful reply', async () => {
  let now = 0;
  const f = setup({
    core: {
      monotonic_now: () => now,
      remote_recovery: {
        retire_replaced() {},
        async recover() {},
      },
    },
  });
  const entered = new Deferred<void>(),
    release = new Deferred<void>();
  let sending: ReturnType<typeof f.send> | undefined;
  try {
    await f.start();
    await f.send();
    const child = await f.child,
      state = f.core.conversation_state('core')!;
    const reference = {
      conversation_id: 'core',
      executor_incarnation: 'remote',
      child_id: 'replaying',
    };
    await child.finish();
    await f.core.wait_until_quiescent();
    state.retained_child_reference = reference;
    Object.defineProperty(child, 'reference', { value: reference });
    expect(
      f.core.start_admission.try_start(
        await f.core.automatic_start_request('reused-remote', 'core'),
      ),
    ).toBe(true);
    const write = vi.spyOn(child, 'write_prompt').mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      return new BackendPromptAccepted({ composed_content_delivered: true });
    });
    sending = f.send('second write on retained child', 'reused-remote');
    await entered.promise;
    const { token } = state.reserved_turn!;
    expect(
      f.database.read((sql) =>
        sql.get(
          'SELECT executor_incarnation,child_id FROM automatic_start_bindings WHERE identity=?',
          ['reused-remote'],
        ),
      ),
    ).toEqual({
      executor_incarnation: reference.executor_incarnation,
      child_id: reference.child_id,
    });
    vi.spyOn(child, 'withdraw_delivery').mockResolvedValue(false);
    let retirement_confirmed = false;
    Object.assign(f.core.options.backend_registry.require_live('codex').child_factory, {
      recover: () => child,
      retained_runs: () => [
        new RetainedBackendRun({
          reference,
          turn: token,
          delivery_uncertain: false,
          retirement_confirmed,
        }),
      ],
    });
    vi.spyOn(child, 'stop').mockImplementation(async () => {
      retirement_confirmed = true;
    });
    const detach = child.detach.bind(child);
    let detached = false;
    vi.spyOn(child, 'detach').mockImplementation(async () => {
      if (detached) return;
      await detach();
      detached = true;
    });
    await f.core.kill('core');
    expect(f.database.read((sql) => read_cancellations(sql, 'core', 10, 0))).toEqual([
      expect.objectContaining({
        turn_number: token.turn_number,
        child_id: reference.child_id,
        executor_incarnation: reference.executor_incarnation,
        reason: 'explicit_kill',
        operation: 'stop',
        outcome: 'succeeded',
        command_id: expect.any(String),
      }),
    ]);
    expect(state.running_turn).toBeNull();
    release.resolve();
    expect((await sending).constructor.name).toBe('PromptDeliveryUncertain');
    expect(f.store.sender_message_outcome('core', 'reused-remote')?.payload.kind).toBe(
      'prompt_delivery_uncertain',
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(f.children).toHaveLength(1);
    // Source-bound reservations can lack a transport child column during preparation.
    now = 1;
    expect(
      f.core.start_admission.try_start(await f.core.automatic_start_request('source-only', 'core')),
    ).toBe(true);
    const source_turn = { conversation_id: 'core', turn_number: token.turn_number + 1 };
    f.core.start_admission.bind(['source-only'], source_turn);
    f.core.start_admission.persist_bindings(f.store.start_admission_database, source_turn);
    f.core.start_admission.bind_source(source_turn, child);
    Object.assign(f.core.options.backend_registry.require_live('codex').child_factory, {
      recover: () => child,
      retained_runs: () => [
        new RetainedBackendRun({
          reference,
          turn: token,
          delivery_uncertain: false,
          retirement_confirmed: true,
        }),
      ],
    });
    await f.core.wait_until_quiescent();
    // The earlier confirmed Stop cleared the active source. This separate retirement
    // names the same retained historical receipt for its source-only binding.
    state.retained_child_reference = reference;
    expect(await f.core.retire_child_for_rebind(state, child)).toBe(true);
    expect(f.core.start_admission.snapshots()).toEqual([]);
    expect(f.database.read((sql) => sql.all('SELECT * FROM automatic_start_bindings'))).toEqual([]);
  } finally {
    release.resolve();
    await sending;
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

// Risk: a retained remote child whose backend has no live instance here loses its prompts to
// "unknown agent backend" and its steer to a refusal.
test('a retained remote child takes prompts and steers without a live instance here', async () => {
  const f = setup();
  try {
    await f.start();
    await f.send('first', 'first');
    const child = await f.child,
      state = f.core.conversation_state('core')!;
    await child.finish();
    await f.core.wait_until_quiescent();
    state.retained_child_reference = {
      conversation_id: 'core',
      executor_incarnation: 'remote',
      child_id: 'retained',
    };
    const registry = f.core.options.backend_registry;
    vi.spyOn(registry, 'get').mockImplementation((id) => ({
      kind: 'unavailable',
      instance_id: id as never,
      driver: null,
      reason: 'No live instance on this home.',
    }));
    expect(await f.send('second', 'second')).toBeInstanceOf(PromptDeliveryStarted);
    expect(
      await f.core.send('core', text_message_content('steer'), {
        sender_label: 'Owner',
        sender_message_id: 'steer',
        mode: 'steer',
      }),
    ).toBeInstanceOf(PromptDeliveryInjected);
    const calls = (await child.inspect()).calls.map((call) => call.command);
    expect(calls.filter((command) => command === 'write_prompt')).toHaveLength(2);
    // A missing local driver cannot prevent the remote task receipt.
    const task_id = 'remote-task';
    await child.emit(new BackgroundTaskStarted({ task_id, task_description: 'Check' }), null);
    await child.emit(new BackgroundTaskEnded({ task_id, task_status: 'completed' }), null);
    await child.flush_events();
    await f.core.wait_until_quiescent();
    expect(f.store.read_events_after('core', 0).at(-1)?.kind).toBe('background_task_ended');
    expect(state.held_prompts).toEqual([]);
    expect(calls.at(-1)).toBe('steer');
  } finally {
    vi.restoreAllMocks();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

// Gap: durable delivery of formerly live-only events needs a receipt before its
// transient frame, so an answer lost after commit cannot publish that frame twice.
test('remote transient frames publish once after their durable receipt without transcript rows', async () => {
  const publish_frame = vi.fn();
  const f = setup({ core: { publish_frame } });
  const identity = {
    executor_incarnation: 'inc',
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    application_revision: 'fixture',
    connection_generation: 0,
  };
  f.database.write((tx) =>
    tx.run('INSERT INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      identity.executor_incarnation,
    ]),
  );
  try {
    await f.start();
    await f.send();
    // Admission announces the accepted message; count only the transient frames below.
    publish_frame.mockClear();
    const token = f.core.runtime_turn('core')!.token;
    const inbox = new InboxStore(
      f.database,
      new FileStaging(f.database_path, ORIGINAL_MAC_MACHINE_ID),
    );
    const before = f.database.read((sql) => sql.all('SELECT * FROM conversation_events'));
    const events = [
      new AgentMessageDelta({ text_delta: 'offline output' }),
      new ModelThinkingHappened(),
      new ToolCallProgress({ tool_call_id: 'tool', detail: 'offline progress' }),
    ];
    for (const [index, event] of events.entries()) {
      const envelope: WireValue<'QueuedEnvelope'> = {
        conversation_id: 'core',
        sender_id: 'sender',
        submission_id: `live-${index}`,
        sequence: index + 1,
        kind: 'backend_event',
        payload: {},
        file_dependencies: [],
      };
      const take = () =>
        f.core.take_backend_event(token, event, {
          in_commit: (tx, apply) => {
            const [receipt, taken] = inbox.accept_in_transaction(tx, envelope, apply, 100, {
              identity,
            });
            return { result: as_object(receipt, 'AcceptanceReceipt'), taken, written: [] };
          },
        });
      const first = await take();
      expect(first.taken).toBe(true);
      expect(first.result.disposition).toBe('accepted');
      expect(publish_frame).toHaveBeenCalledTimes(index + 1);
      const replay = await take();
      expect(replay.taken).toBe(false);
      expect(replay.result).toEqual(first.result);
      expect(publish_frame).toHaveBeenCalledTimes(index + 1);
    }
    expect(f.database.read((sql) => sql.all('SELECT * FROM conversation_events'))).toEqual(before);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

// A wire round-trip alone cannot prove admission and durable storage outside a turn.
// Reuse the real record fixture to protect notices before a prompt and after completion.
test('stores decoded system notices outside turns without another terminal event', async () => {
  const { SystemNoticeReported } = await import('../backends/contracts.ts');
  const { encode_backend_event, decode_event_arguments } =
    await import('../../executor/backend_events.ts');
  const f = setup();
  try {
    await f.start();
    await f.send();
    const child = await f.child;
    const emit = async (notice_text: string) => {
      const [method, args] = encode_backend_event(new SystemNoticeReported({ notice_text }));
      await child.emit(decode_event_arguments({ method, arguments: args }), null);
      await child.flush_events();
    };
    await emit('Claude: Settings file was skipped.');
    await child.finish();
    await f.core.wait_until_quiescent();
    await emit('Claude could not save conversation history.');
    const rows = f.database.read((sql) =>
      sql.all<{ kind: string; payload: string }>(
        'SELECT kind, payload FROM conversation_events WHERE conversation_id = ? ORDER BY sequence',
        ['core'],
      ),
    );
    expect(rows.filter((row) => row.kind === 'system_notice')).toHaveLength(2);
    expect(rows.filter((row) => row.kind === 'turn_ended')).toHaveLength(1);
    expect(JSON.stringify(rows)).toContain('Claude could not save conversation history.');
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
    f.database.close();
  }
});
