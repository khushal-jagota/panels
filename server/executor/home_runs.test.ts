import { afterEach, expect, test, vi } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { dirname } from 'node:path';
import { fixture, fixture_path, create, read } from '../tests/ticket_fixture.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { OWNER } from '../core/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { start_ready_worker_step } from '../runtime/worker_step_start.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { explicit_start } from '../conversation/start_admission/index.ts';
import { restart_worker } from '../tickets/worker_restart.ts';
import { for_every_built_in_backend, registry_of_factories } from '../drivers/testing/registry.ts';
import type {
  BackendChildFactory,
  BackendEventSink,
  ChildReference,
  RetainedBackendChildFactory,
} from '../conversation/backends/contracts.ts';
import { admit_remote_turn } from '../conversation/runtime/remote_turn.ts';
import { COMMAND_POLL_HOLD_SECONDS } from './configuration.ts';
import { MachinePresenceService } from './home_presence.ts';
import { SqliteCommandMailbox } from './home_mailbox.ts';
import { MachineRuns } from './home_runs.ts';
import type { WireValue } from './contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { ConversationCoreOptions } from '../conversation/runtime/contracts.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';

function observe(real: Database) {
  const reads = vi.fn(),
    writes = vi.fn();
  const database: Database = {
    read(work) {
      reads();
      return real.read(work);
    },
    write(work, options) {
      writes();
      return real.write(work, options);
    },
    close() {
      real.close();
    },
  };
  return { database, reads, writes };
}

const answer: WireValue<'ChildCommand'> = {
  command_id: 'answer',
  operation: 'answer_permission_ask',
  child: {
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
    conversation_id: 'remote',
    child_id: 'child',
  },
  turn: { conversation_id: 'remote', turn_number: 1 },
  arguments: { kind: 'answer_permission_ask', ask_id: 'ask', option_id: 'allow' },
  file_dependencies: [],
};

// A localizer fixture alone cannot prove that the home stops an older executor receiving a start.
test('a rekeyed Manager waits for workspace handoff and a retired start does not dispatch', async () => {
  const database = fixture();
  const mailbox = new SqliteCommandMailbox(database);
  const presence = new MachinePresenceService(database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(database, presence, mailbox);
  const identity = {
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: SPOOL_FORMAT_VERSION,
    application_revision: 'workspace-handoff',
    executor_incarnation: answer.child.executor_incarnation,
    connection_generation: 1,
  };
  const lease = {
    identity,
    process_id: 1,
    mac_wall_clock_ms: Date.now(),
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    cleanup_uncertainties: [],
  };
  const resolved_start = {
    conversation_id: 'manager-conversation',
    backend_key: parse_backend_instance_id('codex'),
    model: 'sample-primary',
    reasoning_effort: 'high',
    access: 'full' as const,
    workspace_folder: '/private/fixture',
    workspace_path_policy: 'home_relative' as const,
    dangerous_mode: false,
    role_materials: {
      role_text: 'Manager',
      identity_environment_variables: [
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_existing'],
      ] as [string, string][],
    },
  };
  const options = {
    resolved_start,
    event_sink: { async report() {} },
    message_files: new ConversationMessageFiles(fixture_path(database)),
  };
  database.write((tx) => {
    tx.run(`INSERT INTO managers(id,title,project_id,manager_backend,manager_model,
      manager_reasoning_effort,created_at,updated_at)
      VALUES ('m_existing','Manager','project_vylo','codex','sample-primary','high',1,1)`);
    tx.run("INSERT INTO agents VALUES ('manager_m_existing','manager-conversation',?)", [
      ORIGINAL_MAC_MACHINE_ID,
    ]);
    tx.run("INSERT INTO manager_id_replacements VALUES ('si_existing','m_existing')");
  });
  try {
    await presence.accept_lease(lease);
    expect(() => runs.create(options)).toThrow('finish its update');
    expect(runs.children.size).toBe(0);
    await presence.accept_lease({ ...lease, manager_workspace_handoff: true });
    const child = runs.create(options);
    const old_start: WireValue<'ChildCommand'> = {
      command_id: 'retired-manager-start',
      operation: 'start',
      child: child.reference,
      turn: null,
      file_dependencies: [],
      arguments: {
        kind: 'start',
        canonical_skill_snapshot: { required_skill_names: [], sources: [] },
        resolved_start: {
          ...resolved_start,
          role_materials: {
            ...resolved_start.role_materials,
            identity_environment_variables: [
              ['PLAN_ACTOR', 'manager'],
              ['PLAN_MANAGER_ID', 'si_existing'],
            ],
          },
        },
      },
    };
    expect(await runs.put(old_start)).toBe(true);
    expect((await mailbox.poll(identity, 0, 0)).commands).toEqual([]);
    const starting = child.start(resolved_start, {
      vendor_session_cursor: 'retained-provider-session',
      require_session_load: true,
    });
    await vi.waitFor(() => expect(runs.start_command(child.reference)).not.toBeNull());
    const { commands } = await mailbox.poll(identity, 0, 0);
    expect(commands.map((row) => row.child_command?.arguments)).toMatchObject([
      {
        kind: 'start',
        previous_manager_id: 'si_existing',
        vendor_session_cursor: 'retained-provider-session',
      },
    ]);
    // A home restart must observe this exact start before rewriting a never-run prompt.
    const start = commands[0].child_command!;
    const restored = runs.recover(child.reference)!;
    const failure = {
      command_id: start.command_id,
      child: start.child,
      disposition: 'refused' as const,
      result: { error_type: 'SessionContinuityFailed', error_message: 'Saved history is empty.' },
    };
    const { SessionContinuityFailed } = await import('../conversation/backends/contracts.ts');
    const refused = expect(starting).rejects.toBeInstanceOf(SessionContinuityFailed);
    await mailbox.finish_by_proof(start.command_id, failure);
    await refused;
    await expect(restored.observe_session_load()).rejects.toBeInstanceOf(SessionContinuityFailed);
  } finally {
    const stop = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([runs.stop(stop), presence.stop(stop), mailbox.stop(stop)]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled()]);
  }
});

// A missing attachment must fail before it can reconstruct drains or observe a lease.
test('run startup refuses missing conversations before effects', async () => {
  const { database, reads, writes } = observe(fixture());
  const mailbox = new SqliteCommandMailbox(database);
  const presence = new MachinePresenceService(database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(database, presence, mailbox);
  const lease = vi.spyOn(presence, 'current_identity');
  try {
    await expect(runs.resume_replacement_drains()).rejects.toThrow(
      'require attached conversations',
    );
    await expect(runs.incarnation_replaced('old', 'fresh')).rejects.toThrow(
      'require attached conversations',
    );
    await expect(runs.save_answer(answer)).rejects.toThrow('require attached conversations');
    expect([reads.mock.calls.length, writes.mock.calls.length, lease.mock.calls.length]).toEqual([
      0, 0, 0,
    ]);
    expect(runs.children.size).toBe(0);
  } finally {
    const options = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([runs.stop(options), presence.stop(options), mailbox.stop(options)]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled()]);
  }
});

// The helper predicate alone did not prove that save_answer applies it before the core call.
test('answer admission refuses an exact unsafe turn before the core callback', async () => {
  const { database: real, core } = setup();
  const { database, reads, writes } = observe(real);
  const mailbox = new SqliteCommandMailbox(database);
  const presence = new MachinePresenceService(database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(database, presence, mailbox);
  const emit = vi.spyOn(core, 'emit_answer');
  const unused = async () => {
    throw new Error('No other core callback belongs to answer admission');
  };
  runs.conversations = {
    emit_answer: core.emit_answer.bind(core),
    retire_replaced_remote_child: unused,
    resume_undelivered_prompt: unused,
    await_late_steer: unused,
    confirm_remote_child_termination: unused,
    confirm_remote_prompt_accepted: unused,
    reconcile_remote_command: unused,
    stop_interrupted_remote_child: unused,
  };
  try {
    await expect(
      runs.save_answer({
        ...answer,
        turn: { conversation_id: 'remote', turn_number: Number.MAX_SAFE_INTEGER + 1 },
      }),
    ).rejects.toThrow('Remote turn number exceeds the safe integer range');
    expect(emit).not.toHaveBeenCalled();
    expect([reads.mock.calls.length, writes.mock.calls.length]).toEqual([0, 0]);
    expect(
      admit_remote_turn({ conversation_id: 'remote', turn_number: Number.MAX_SAFE_INTEGER }),
    ).toEqual({ conversation_id: 'remote', turn_number: Number.MAX_SAFE_INTEGER });
  } finally {
    const options = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([
      runs.stop(options),
      presence.stop(options),
      mailbox.stop(options),
      core.shutdown(options),
    ]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled(), core.settled()]);
  }
});

// Reuse the real core/record fixture without a provider process or artifact transport.
// Earlier acknowledgement tests cannot prove that mailbox placement stays pending.
async function remote_fixture(scenario: 'normal' | 'early' | 'after_stop' = 'normal') {
  const early_result = scenario === 'early';
  const { for_every_built_in_backend, registry_of_factories } =
    await import('../drivers/testing/registry.ts');
  const { MachineRemoteChild } = await import('./home_remote_child.ts');
  const { Deferred } = await import('../core/deferred.ts');
  const { RetainedBackendRun } = await import('../conversation/backends/contracts.ts');
  const reference = { ...answer.child, conversation_id: 'core' };
  const placed = new Deferred<WireValue<'ChildCommand'>>();
  const put_released = new Deferred<void>();
  const prompts: WireValue<'ChildCommand'>[] = [];
  let steer = async (
    _command: WireValue<'ChildCommand'>,
  ): Promise<WireValue<'CommandOutcome'> | import('./home_remote_child.ts').LateSteer | null> => {
    throw new Error('unexpected steer');
  };
  let may_have_sent = false;
  let present = true;
  const commands: import('./home_remote_child.ts').RemoteChildCommands = {
    start_command: () => null,
    async put(command) {
      if (command.operation === 'write_prompt') {
        prompts.push(command);
        placed.resolve(command);
        if (early_result) await put_released.promise;
      }
      return true;
    },
    wait_prompt_result(command, options) {
      if (command.operation === 'start' && early_result)
        return Promise.resolve({
          command_id: command.command_id,
          child: reference,
          disposition: 'succeeded' as const,
          result: { default_model_ids: ['remote-default'] },
        });
      return runs.wait_prompt_result(command, options);
    },
    machine_is_present: () => present,
    deliver_steer(command) {
      return steer(command);
    },
    async stop(command) {
      return {
        command_id: command.command_id,
        child: reference,
        disposition: 'succeeded',
        result: {},
      };
    },
    async save_answer() {
      throw new Error('unexpected answer');
    },
    async cancel_initial_delivery() {
      return may_have_sent;
    },
    retire_child() {},
  };
  const skill_snapshot = () => ({
    required_skill_names: ['panels', 'panels-worker'],
    sources: ['panels', 'panels-worker'].map((skill_name) => ({
      skill_name,
      source_text: `---\nname: ${skill_name}\ndescription: Test skill\n---\nTest.`,
    })),
  });
  let retained_pending: WireValue<'ChildCommand'> | null = null;
  let retained_turn: WireValue<'TurnToken'> = { conversation_id: 'core', turn_number: 0 };
  let retained_run_ended = false;
  let incarnation_current = true;
  const proxy = new MachineRemoteChild(reference, commands, skill_snapshot);
  let started = false;
  const next_child = () => {
    if (started) return new MachineRemoteChild(reference, commands, skill_snapshot);
    started = true;
    return proxy;
  };
  const factory = Object.assign(next_child, {
    recover: () =>
      new MachineRemoteChild(reference, commands, skill_snapshot, {
        pending_prompt: retained_pending,
      }),
    retained_runs: () => [
      new RetainedBackendRun({
        reference,
        turn: retained_pending?.turn ?? retained_turn,
        pending_prompt: retained_pending,
        delivery_uncertain: false,
        retirement_confirmed: retained_run_ended,
        incarnation_current,
      }),
    ],
  });
  const f = setup({
    core: {
      backend_registry: registry_of_factories(for_every_built_in_backend(() => factory)),
    },
  });
  const mailbox = new SqliteCommandMailbox(f.database);
  const presence = new MachinePresenceService(f.database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(f.database, presence, mailbox);
  runs.conversations = f.core;
  if (early_result) {
    const { ConversationStartRequest } = await import('../conversation/contracts.ts');
    await f.core.start_conversation(
      new ConversationStartRequest({
        conversation_id: 'core',
        model: '',
        workspace_folder: '/workspace',
      }),
    );
  } else await f.start();
  if (scenario === 'after_stop') {
    // The original child retired and the replacement loaded the session before this write.
    const { record_cancellation, finish_cancellation } =
      await import('../conversation/cancellations.ts');
    const turn = { conversation_id: 'core', turn_number: 1 };
    const cancel = record_cancellation(
      f.database,
      turn,
      { ...reference, child_id: 'retired' },
      'cancel',
      { reason: 'explicit_interrupt' },
      1,
    );
    finish_cancellation(f.database, cancel, 'uncertain', 2);
    f.store.transition_lifecycle('core', [
      {
        kind: 'attempt',
        identity: cancel.id,
        turn_number: 1,
        operation: 'cancel',
        status: 'unknown',
        provider_identity: cancel.id,
      },
    ]);
  }
  expect(
    f.core.start_admission.try_start(await f.core.automatic_start_request('sender', 'core')),
  ).toBe(true);
  const sending = f.send();
  const command = await placed.promise;
  const state = f.core.conversations.get('core')!;
  if (!early_result)
    await vi.waitFor(() => expect(mailbox.has_waiter(command.command_id)).toBe(true));
  const save_result = (outcome: WireValue<'CommandOutcome'>, target = command) => {
    const envelope = {
      command_id: target.command_id,
      command_sequence: prompts.indexOf(target) + 1,
      created_at_vps_ms: 1,
      child_command: target,
    };
    // Native results commit before publication. An early observer can reread the row.
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id,outcome_json) VALUES(?,?,?,?,?,?,?,'finished',1,?,?) ON CONFLICT(command_id) DO UPDATE SET state='finished',outcome_json=excluded.outcome_json",
        [
          target.command_id,
          target.child.executor_incarnation,
          target.operation,
          'core',
          target.child.child_id,
          target.turn!.turn_number,
          JSON.stringify(envelope),
          runs.machine_id,
          JSON.stringify({
            command_id: target.command_id,
            child_outcome: outcome,
            model_list: null,
          }),
        ],
      ),
    );
    return envelope;
  };
  const finish = async (outcome: WireValue<'CommandOutcome'>, target = command) => {
    const envelope = save_result(outcome, target);
    put_released.resolve();
    await mailbox.publish_settlements([
      [envelope, { command_id: target.command_id, child_outcome: outcome, model_list: null }],
    ]);
    return sending;
  };
  const close = async () => {
    const options = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([
      runs.stop(options),
      presence.stop(options),
      mailbox.stop(options),
      f.core.shutdown(options),
    ]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled(), f.core.settled()]);
  };
  return {
    ...f,
    /** `replaced` restores a turn whose machine process is gone, with its prompt withdrawn. */
    restore: (
      pending = true,
      replaced?: {
        turn: WireValue<'TurnToken'>;
        remote_recovery: NonNullable<ConversationCoreOptions['remote_recovery']>;
        incarnation_current?: boolean;
      },
    ) => {
      retained_pending = pending ? command : null;
      retained_turn = replaced?.turn ?? command.turn!;
      incarnation_current = replaced?.incarnation_current ?? replaced === undefined;
      const restarted = setup({
        restart_of: f.database,
        core: {
          backend_registry: registry_of_factories(for_every_built_in_backend(() => factory)),
          ...(replaced && { remote_recovery: replaced.remote_recovery }),
        },
      });
      runs.conversations = restarted.core;
      return restarted;
    },
    reference,
    proxy,
    command,
    state,
    sending,
    save_result,
    finish,
    close,
    mailbox,
    prompts,
    offline: () => {
      present = false;
    },
    end_run: () => {
      retained_run_ended = true;
    },
    on_steer: (answer: typeof steer) => {
      steer = answer;
    },
    fetched: () => {
      may_have_sent = true;
    },
  };
}

test.each([
  [
    'succeeded',
    { kind: 'prompt_accepted', composed_content_delivered: true, agent_acceptance_proven: true },
    'PromptDeliveryStarted',
    'started',
  ],
  [
    'succeeded',
    { kind: 'prompt_accepted', composed_content_delivered: true, agent_acceptance_proven: false },
    'PromptDeliveryStarted',
    'started',
  ],
  [
    'refused',
    { error_type: 'PromptWriteRefused', error_message: 'input failed before native send' },
    'PromptDeliveryRefused',
    'refused',
  ],
  [
    'uncertain',
    { error_type: 'PromptWriteFailed', error_message: 'reply lost after native send' },
    'PromptDeliveryUncertain',
    'unknown',
  ],
] as const)(
  'remote admission waits for native %s without an artifact receipt',
  async (disposition, result, fate, status) => {
    // For proven acceptance, commit before waiter registration. The waiter must reread the receipt.
    const early = 'agent_acceptance_proven' in result && result.agent_acceptance_proven;
    const f = await remote_fixture(early ? 'early' : 'normal');
    try {
      expect(f.mailbox.has_waiter(f.command.command_id)).toBe(!early);
      expect(f.state.phase).toBe('starting');
      expect(await f.core.is_running('core')).toBe(false);
      expect(
        f.store.lifecycle_facts('core').find((fact) => fact.operation === 'prompt')?.status,
      ).toBe('intent');
      expect(
        (
          await f.finish({
            command_id: f.command.command_id,
            child: f.reference,
            disposition,
            result,
          })
        ).constructor.name,
      ).toBe(fate);
      // A fresh home needs the start reply before a remote prompt, even for early acceptance.
      if (early) expect(f.store.read_conversation('core')?.model).toBe('remote-default');
      expect(
        f.store.lifecycle_facts('core').find((fact) => fact.operation === 'prompt')?.status,
      ).toBe(status);
      expect(await f.core.is_running('core')).toBe(disposition === 'succeeded');
      expect(
        f.database.read((sql) => sql.all('SELECT identity FROM automatic_start_bindings')),
      ).toEqual(
        disposition === 'refused' ||
          (disposition === 'succeeded' &&
            'agent_acceptance_proven' in result &&
            result.agent_acceptance_proven)
          ? []
          : [{ identity: 'sender' }],
      );
      if (disposition === 'uncertain') {
        expect(f.state.delivery_uncertain).toBe(true);
        expect((await f.send('later', 'later')).constructor.name).toBe('PromptDeliveryQueued');
        expect(f.state.held_prompts).toHaveLength(1);
      }
    } finally {
      await f.close();
    }
  },
);

// A fetched prompt lacks a result, but Stop must still withdraw observation.
test('cancel unblocks fetched remote admission without claiming non-delivery', async () => {
  const f = await remote_fixture();
  try {
    f.fetched();
    await expect(f.core.kill('core')).rejects.toMatchObject({ code: 'retry_later' });
    expect((await f.sending).constructor.name).toBe('PromptDeliveryUncertain');
    expect(f.state.reserved_turn).toBe(null);
    expect(await f.core.is_running('core')).toBe(false);
    expect(f.state.delivery_uncertain).toBe(true);
  } finally {
    await f.close();
  }
});

// A restored turn can carry the old mailbox-placement receipt. A failed result
// must end that active turn without replacing its historical prompt receipt.
test.each(['refused', 'uncertain'] as const)(
  'a matching %s prompt result ends a stale active turn once',
  async (disposition) => {
    const { TurnEnded } = await import('../conversation/backends/contracts.ts');
    const f = await remote_fixture();
    const outcome = {
      command_id: f.command.command_id,
      child: f.reference,
      disposition,
      result: { error_type: 'PromptWriteRefused', error_message: 'native outcome' },
    };
    try {
      await f.finish({
        ...outcome,
        disposition: 'succeeded',
        result: { kind: 'prompt_accepted', composed_content_delivered: true },
      });
      const token = f.state.running_turn!.token;
      await f.core.reconcile_remote_command(f.command, { ...outcome, command_id: 'stale-command' });
      await f.core.reconcile_remote_command(
        { ...f.command, child: { ...f.reference, child_id: 'stale-child' } },
        { ...outcome, child: { ...f.reference, child_id: 'stale-child' } },
      );
      await f.core.reconcile_remote_command(
        { ...f.command, turn: { ...token, turn_number: token.turn_number + 1 } },
        outcome,
      );
      expect(await f.core.is_running('core')).toBe(true);
      const publish = () =>
        f.mailbox.publish_settlements([
          [
            {
              command_id: f.command.command_id,
              command_sequence: 1,
              created_at_vps_ms: 1,
              child_command: f.command,
            },
            { command_id: f.command.command_id, child_outcome: outcome, model_list: null },
          ],
        ]);
      await publish();
      await vi.waitFor(() => expect(f.state.running_turn).toBe(null));
      const count = f.store.read_events_after('core', 0).length;
      expect(
        f.store.lifecycle_facts('core').find((fact) => fact.operation === 'prompt')?.status,
      ).toBe('started');
      expect(f.store.lifecycle_facts('core').find((fact) => fact.kind === 'turn')?.status).toBe(
        'failed',
      );
      await publish();
      await f.core.reconcile_remote_command(f.command, outcome);
      await f.core.take_backend_event(
        token,
        new TurnEnded({ ending: 'failed', error_summary: 'late synthetic ending' }),
      );
      expect(f.store.read_events_after('core', 0)).toHaveLength(count);
      if (disposition === 'uncertain') expect(f.state.child_is_quarantined).toBe(true);
    } finally {
      await f.close();
    }
  },
);

// This exercises the actual steer receipt barrier, rather than calling its
// reconciliation method after the barrier already completed.
test('a native no-turn refusal crosses the steer barrier and leaves a newer turn intact', async () => {
  const { BackendSteerRefused, TurnEnded } = await import('../conversation/backends/contracts.ts');
  const { text_message_content } = await import('../conversation/message_content.ts');
  const f = setup();
  const mailbox = new SqliteCommandMailbox(f.database);
  const presence = new MachinePresenceService(f.database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(f.database, presence, mailbox);
  runs.conversations = f.core;
  try {
    await f.start();
    await f.send();
    const child = await f.child;
    const state = f.core.conversations.get('core')!;
    const token = state.running_turn!.token;
    const reference = { ...answer.child, conversation_id: 'core' };
    state.retained_child_reference = reference;
    const command: WireValue<'ChildCommand'> = {
      command_id: 'no-turn-steer',
      child: reference,
      turn: token,
      operation: 'steer',
      arguments: {
        kind: 'steer',
        sender_label: 'Owner',
        content: [{ text: 'more' }],
        sender_content: null,
      },
    };
    const outcome: WireValue<'CommandOutcome'> = {
      command_id: command.command_id,
      child: reference,
      disposition: 'succeeded',
      result: { kind: 'steer_refused', refusal_reason: 'no_running_turn_to_steer_into' },
    };
    vi.spyOn(child, 'steer').mockImplementation(async () => {
      await mailbox.publish_settlements([
        [
          {
            command_id: command.command_id,
            command_sequence: 1,
            created_at_vps_ms: 1,
            child_command: command,
          },
          { command_id: command.command_id, child_outcome: outcome, model_list: null },
        ],
      ]);
      expect(state.steer_settlements.size).toBe(1);
      return new BackendSteerRefused({ refusal_reason: 'no_running_turn_to_steer_into' });
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await f.core.send('core', text_message_content('more'), {
      sender_label: 'Owner',
      sender_message_id: 'more',
      mode: 'steer',
    });
    // The refusal alone leaves turn one running. The wait ends it and starts the queued message.
    expect(state.running_turn?.token.turn_number).toBe(token.turn_number);
    await vi.advanceTimersByTimeAsync(60_001);
    await vi.waitFor(() =>
      expect(state.running_turn?.token.turn_number).toBe(token.turn_number + 1),
    );
    const count = f.store.read_events_after('core', 0).length;
    await f.core.reconcile_remote_command(command, outcome);
    await f.core.take_backend_event(token, new TurnEnded({ ending: 'failed' }));
    expect(state.running_turn?.token.turn_number).toBe(token.turn_number + 1);
    expect(f.store.read_events_after('core', 0)).toHaveLength(count);
    expect(
      f.store
        .lifecycle_facts('core')
        .find((fact) => fact.operation === 'prompt' && fact.turn_number === token.turn_number)
        ?.status,
    ).toBe('started');
    state.retained_child_reference = null;
  } finally {
    vi.useRealTimers();
    const options = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([
      runs.stop(options),
      presence.stop(options),
      mailbox.stop(options),
      f.core.shutdown(options),
    ]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled(), f.core.settled()]);
  }
});

// Risk: a steer refusal can reach the core before the turn's real ending, which travels the ordered
// outbox. The refusal alone must not end the turn as failed. After the 60-second wait the core ends
// it as completed, and the turn's late closing events must still be kept. Existing coverage only
// proves that a refusal leaves a newer turn intact. The sender varies as in the incident (an owner
// steer and a system notice); the branch reads no backend identity, so Codex and Claude share it.
test.each([['Owner'], ['Panels notice']] as const)(
  'a no-turn steer refusal from %s waits for the real ending before the core ends the turn',
  async (sender_label) => {
    const { AgentMessageCompleted, TokenUsageReported, TurnEnded } =
      await import('../conversation/backends/contracts.ts');
    const { NO_TURN_STEER_FALLBACK_SECONDS } = await import('../conversation/runtime/remote.ts');
    const { text_message_content } = await import('../conversation/message_content.ts');
    const prompt_accepted: WireValue<'CommandOutcome'> = {
      command_id: '',
      child: undefined as never,
      disposition: 'succeeded',
      result: {
        kind: 'prompt_accepted',
        composed_content_delivered: true,
        agent_acceptance_proven: true,
      },
    };
    const run = async (
      work: (
        f: Awaited<ReturnType<typeof remote_fixture>>,
        refuse: () => Promise<void>,
      ) => Promise<void>,
    ) => {
      const f = await remote_fixture();
      try {
        await f.finish({
          ...prompt_accepted,
          command_id: f.command.command_id,
          child: f.reference,
        });
        const steer: WireValue<'ChildCommand'> = {
          command_id: 'no-turn-steer',
          child: f.reference,
          turn: f.state.running_turn!.token,
          operation: 'steer',
          arguments: {
            kind: 'steer',
            sender_label,
            content: [{ text: 'more' }],
            sender_content: null,
          },
        };
        const refusal: WireValue<'CommandOutcome'> = {
          command_id: steer.command_id,
          child: f.reference,
          disposition: 'succeeded',
          result: { kind: 'steer_refused', refusal_reason: 'no_running_turn_to_steer_into' },
        };
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await work(f, () => f.core.reconcile_remote_command(steer, refusal));
      } finally {
        vi.useRealTimers();
        await f.close();
      }
    };
    const endings = (f: Awaited<ReturnType<typeof remote_fixture>>) =>
      f.store
        .read_events_after('core', 0)
        .flatMap((row) =>
          row.payload.kind === 'turn_ended'
            ? [{ ending: row.payload.ending, error: row.payload.error_summary }]
            : [],
        );
    const queue_message = async (f: Awaited<ReturnType<typeof remote_fixture>>) =>
      expect((await f.send('queued', 'queued')).constructor.name).toBe('PromptDeliveryQueued');
    const wait = () => vi.advanceTimersByTimeAsync(NO_TURN_STEER_FALLBACK_SECONDS * 1000 + 1);

    // The real ending arrives inside the limit: one completed ending, the message once.
    await run(async (f, refuse) => {
      const token = f.state.running_turn!.token;
      await queue_message(f);
      await refuse();
      expect(f.state.running_turn).not.toBe(null);
      expect(endings(f)).toEqual([]);
      await f.core.take_backend_event(token, new TurnEnded({ ending: 'completed' }));
      await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
      await wait();
      expect(endings(f)).toEqual([{ ending: 'completed', error: null }]);
      expect(f.prompts).toHaveLength(2);
    });

    // No ending arrives: the core ends the turn as completed, and late closing events are kept.
    await run(async (f, refuse) => {
      const token = f.state.running_turn!.token;
      await queue_message(f);
      await refuse();
      await wait();
      await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
      expect(endings(f)).toEqual([{ ending: 'completed', error: null }]);
      const count = () => f.store.read_events_after('core', 0).length;
      await f.core.take_backend_event(
        token,
        new AgentMessageCompleted({ content: text_message_content('closing words') }),
      );
      await f.core.take_backend_event(token, new TokenUsageReported({ output_tokens: 7 }));
      expect(
        f.store
          .read_events_after('core', 0)
          .map((row) => row.payload.kind)
          .slice(-2),
      ).toEqual(['agent_message', 'token_usage']);
      const kept = count();
      await f.core.take_backend_event(
        token,
        new TurnEnded({ ending: 'failed', error_summary: 'late' }),
      );
      expect(count()).toBe(kept);
      expect(endings(f)).toEqual([{ ending: 'completed', error: null }]);
      expect(f.prompts).toHaveLength(2);
    });

    // The real ending came first: the later refusal changes nothing.
    await run(async (f, refuse) => {
      await queue_message(f);
      await f.core.take_backend_event(
        f.state.running_turn!.token,
        new TurnEnded({ ending: 'completed' }),
      );
      await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
      const count = f.store.read_events_after('core', 0).length;
      await refuse();
      await wait();
      expect(f.store.read_events_after('core', 0)).toHaveLength(count);
      expect(endings(f)).toEqual([{ ending: 'completed', error: null }]);
    });
  },
);

// The fixture has no artifact transport, so artifact delivery stays blocked throughout.
// The Mac's prompt failed before its native send while the home still showed that turn
// running. A recap promoted into that turn must wait for the next turn, not disappear.
// The uncertain case is the control: a send that may have arrived is never repeated.
test.each(['refused', 'uncertain'] as const)(
  'a promoted recap whose remote steer is %s after a remote pre-send failure',
  async (steer_fate) => {
    const f = await remote_fixture();
    const publish = (command: WireValue<'ChildCommand'>, outcome: WireValue<'CommandOutcome'>) =>
      f.mailbox.publish_settlements([
        [
          {
            command_id: command.command_id,
            command_sequence: 100,
            created_at_vps_ms: 1,
            child_command: command,
          },
          { command_id: command.command_id, child_outcome: outcome, model_list: null },
        ],
      ]);
    const recap_rows = () =>
      f.store
        .read_events_after('core', 0)
        .filter(
          (row) => 'sender_message_id' in row.payload && row.payload.sender_message_id === 'recap',
        )
        .map((row) => row.kind);
    try {
      await f.finish({
        command_id: f.command.command_id,
        child: f.reference,
        disposition: 'succeeded',
        result: {
          kind: 'prompt_accepted',
          composed_content_delivered: true,
          agent_acceptance_proven: true,
        },
      });
      expect((await f.send('recap', 'recap')).constructor.name).toBe('PromptDeliveryQueued');
      const held = (await f.core.held_prompts('core'))[0];
      let steer_command: WireValue<'ChildCommand'> | null = null;
      let steer_outcome: WireValue<'CommandOutcome'> | null = null;
      f.on_steer(async (command) => {
        steer_command = command;
        steer_outcome = {
          command_id: command.command_id,
          child: f.reference,
          ...(steer_fate === 'refused'
            ? {
                disposition: 'succeeded',
                result: { kind: 'steer_refused', refusal_reason: 'no_running_turn_to_steer_into' },
              }
            : {
                disposition: 'uncertain',
                result: { error_type: 'PromptWriteFailed', error_message: 'reply lost' },
              }),
        };
        await publish(command, steer_outcome);
        return steer_outcome;
      });
      const promoted = await f.core.promote_held_prompt('core', held.held_prompt_id, 'steer');
      expect(promoted?.constructor.name).toBe(
        steer_fate === 'refused' ? 'PromptDeliveryQueued' : 'PromptDeliveryUncertain',
      );
      // The definite native failure of the earlier prompt reaches the core and ends its turn.
      await publish(f.command, {
        command_id: f.command.command_id,
        child: f.reference,
        disposition: 'refused',
        result: { error_type: 'PromptWriteRefused', error_message: 'input failed before send' },
      });
      if (steer_fate === 'refused') {
        await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
        expect(f.prompts[1].arguments).toMatchObject({ content: [{ text: 'recap' }] });
        await f.finish(
          {
            command_id: f.prompts[1].command_id,
            child: f.reference,
            disposition: 'succeeded',
            result: {
              kind: 'prompt_accepted',
              composed_content_delivered: true,
              agent_acceptance_proven: true,
            },
          },
          f.prompts[1],
        );
        await vi.waitFor(() => expect(recap_rows()).toEqual(['prompt']));
        expect(await f.core.held_prompts('core')).toEqual([]);
        // A late copy of the same native refusal changes nothing.
        await publish(steer_command!, steer_outcome!);
        await f.core.wait_until_quiescent();
        expect(recap_rows()).toEqual(['prompt']);
      } else {
        await vi.waitFor(() => expect(f.state.running_turn).toBe(null));
        await f.core.wait_until_quiescent();
        expect(recap_rows()).toEqual(['prompt_delivery_uncertain']);
        expect(await f.core.held_prompts('core')).toEqual([]);
      }
      expect(f.prompts).toHaveLength(steer_fate === 'refused' ? 2 : 1);
    } finally {
      await f.close();
    }
  },
);

// This test needs real WAL commits and independent reads, but no recovery after power loss.
// A disk sync for each commit made both Worker starts depend on the CI disk speed.
function restart_ticket_database(): Database {
  const calls = vi.spyOn(BetterSqlite3.prototype, 'pragma');
  try {
    const database = fixture();
    const writer = calls.mock.contexts.find(
      (connection): connection is BetterSqlite3.Database =>
        connection instanceof BetterSqlite3 &&
        !connection.readonly &&
        connection.name === fixture_path(database),
    );
    if (!writer) throw new Error('Missing restart fixture writer');
    writer.pragma('synchronous = NORMAL');
    return database;
  } finally {
    calls.mockRestore();
  }
}

// Vitest can time out before the test body reaches finally. This hook runs before
// the Ticket fixture closes its database. Stopping the mailbox wakes the pending poll.
let close_restart_fixture: (() => Promise<void>) | undefined;
afterEach(async () => {
  const close = close_restart_fixture;
  close_restart_fixture = undefined;
  await close?.();
});

// Risk: unit fakes reuse the same retained-run object across calls, hiding identity bugs in
// confirm_killed_source when restarting a running Mac Ticket through ExecutorStore.retained_runs().
test('restart-worker completes for a running Mac Ticket through the real admitted_runs path', async () => {
  const database = restart_ticket_database();
  database.write((tx) =>
    tx.run('INSERT INTO conversation_runtime_epoch VALUES (1,?)', ['test-runtime']),
  );
  const mailbox = new SqliteCommandMailbox(database);
  const presence = new MachinePresenceService(database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(database, presence, mailbox);
  const factory = runs.as_factory();
  const f = setup({
    restart_of: database,
    core: {
      backend_registry: registry_of_factories(for_every_built_in_backend(() => factory)),
    },
  });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: dirname(f.database_path),
  });
  runs.conversations = f.core;
  f.core.configure_worker_cleanup_recheck((source, ticket_id) =>
    runs.recheck_cleanup(source, ticket_id),
  );
  const identity: WireValue<'ExecutorIdentity'> = {
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: SPOOL_FORMAT_VERSION,
    application_revision: 'synthetic-mac',
    executor_incarnation: answer.child.executor_incarnation,
    connection_generation: 1,
  };
  let polling = true;
  let after = 0;
  const run_poll_loop = async () => {
    while (polling) {
      const reply = await mailbox.poll(identity, after, COMMAND_POLL_HOLD_SECONDS);
      if (!reply.commands.length) continue;
      const outcomes: WireValue<'CommandOutcomeReport'>['outcomes'] = [];
      const stops: WireValue<'ChildCommand'>[] = [];
      for (const envelope of reply.commands) {
        after = Number(envelope.command_sequence);
        const command = envelope.child_command;
        if (command == null) continue;
        if (command.operation === 'stop') {
          stops.push(command);
          continue;
        }
        const result =
          command.operation === 'write_prompt'
            ? {
                kind: 'prompt_accepted' as const,
                composed_content_delivered: true,
                agent_acceptance_proven: true,
              }
            : command.operation === 'recheck_cleanup'
              ? { complete: true, reason: 'No active child' }
              : {};
        outcomes.push({
          command_id: command.command_id,
          child_outcome: {
            command_id: command.command_id,
            child: command.child,
            disposition: 'succeeded',
            result,
          } as WireValue<'CommandOutcome'>,
          model_list: null,
        });
      }
      if (outcomes.length) await mailbox.record_results(identity, { outcomes });
      // The Mac proves a stop with a child_stopped item, not a command result.
      for (const stop of stops) {
        const outcome = {
          command_id: stop.command_id,
          child: stop.child,
          disposition: 'succeeded',
          result: {},
        } as WireValue<'CommandOutcome'>;
        await runs.validate_stop(outcome);
        await runs.accept_stop_receipt(outcome, {
          disposition: 'accepted',
          result: { recorded: true, stop_command_id: stop.command_id, stopped_child: stop.child },
        } as unknown as WireValue<'AcceptanceReceipt'>);
      }
    }
  };
  let poll_loop: Promise<void> = Promise.resolve();
  close_restart_fixture = async () => {
    polling = false;
    const options = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([
      runs.stop(options),
      presence.stop(options),
      mailbox.stop(options),
      poll_loop,
      f.core.shutdown(options),
    ]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled(), f.core.settled()]);
  };
  await presence.accept_lease({
    identity,
    process_id: 4242,
    mac_wall_clock_ms: Date.now(),
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    cleanup_uncertainties: [],
    driver_kinds: ['codex', 'claude'],
  });
  poll_loop = run_poll_loop();
  const check_restart = async () => {
    const ticket = create(f.database, { now: 100 });
    f.database.write((tx) => {
      tx.run("UPDATE tickets SET locale='external',machine_id=? WHERE id=?", [
        ORIGINAL_MAC_MACHINE_ID,
        ticket.id,
      ]);
      tx.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE ticket_id=?", [ticket.id]);
    });
    const step_options = {
      connect_database: () => f.database,
      conversation_system: f.core,
      worker_type_registry: configured_worker_type_registry(),
      now: () => 100,
    };
    const initial = await explicit_start(() => start_ready_worker_step(ticket.id, step_options));
    expect(initial.started).toBe(true);
    const first_conversation_id = read(f.database, ticket.id).conversation_id!;
    expect(first_conversation_id).toBeTruthy();
    expect(await f.core.is_running(first_conversation_id)).toBe(true);
    const restarted = await restart_worker(f.core, f.database, OWNER, ticket.id, {
      now: () => 101,
    });
    expect(restarted).toMatchObject({
      ticket_id: ticket.id,
      killed_conversation_id: first_conversation_id,
      killed_conversation_looked_running: true,
      step_queued: true,
      step_waits_for: null,
    });
    expect(
      (await explicit_start(() => start_ready_worker_step(ticket.id, step_options))).started,
    ).toBe(true);
    const next_conversation_id = read(f.database, ticket.id).conversation_id;
    expect(next_conversation_id).toBeTruthy();
    expect(next_conversation_id).not.toBe(first_conversation_id);
    // The restart unlinked the old conversation. The fresh step started the next one.
    expect(restarted.conversation_id).toBeNull();
    expect(await f.core.is_running(first_conversation_id)).toBe(false);
    expect(await f.core.is_running(next_conversation_id!)).toBe(true);
  };
  // Only teardown ends the poll loop. Report a Mac failure while the Worker waits for its reply.
  await Promise.race([check_restart(), poll_loop]);
});

// Gap: adjacent peers ignore unknown fields, so answer attachments must refuse before a pre-28 dispatch.
test('attachment answers refuse old or unknown executor identity before any native answer', async () => {
  const { database } = observe(fixture());
  const mailbox = new SqliteCommandMailbox(database);
  const presence = new MachinePresenceService(database, mailbox, { changes: new ChangeSignal() });
  const runs = new MachineRuns(database, presence, mailbox);
  const identity = vi.spyOn(presence, 'current_identity');
  const command: WireValue<'ChildCommand'> = {
    ...answer,
    operation: 'answer_user_input',
    arguments: {
      kind: 'answer_user_input',
      request_id: 'q',
      answers: [
        {
          question_id: 'proof',
          answers: [],
          attachments: [
            {
              stored_file_id: 'f_proof',
              file_name: 'proof.txt',
              media_type: 'text/plain',
              byte_count: 3,
            },
          ],
        },
      ],
    },
  };
  try {
    identity.mockReturnValue({
      protocol_version: 27,
      spool_format_version: 5,
      application_revision: 'old',
      executor_incarnation: answer.child.executor_incarnation,
      connection_generation: 0,
    });
    await expect(runs.save_answer(command)).rejects.toThrow('Update the executor');
    identity.mockReturnValue(null);
    await expect(runs.save_answer(command)).rejects.toThrow('Update the executor');
    identity.mockReturnValue({
      protocol_version: 28,
      spool_format_version: 5,
      application_revision: 'current',
      executor_incarnation: answer.child.executor_incarnation,
      connection_generation: 0,
    });
    // A current peer passes capability admission and reaches the ordinary core attachment guard.
    await expect(runs.save_answer(command)).rejects.toThrow('require attached conversations');
  } finally {
    const options = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([runs.stop(options), presence.stop(options), mailbox.stop(options)]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled()]);
  }
});

// Gap: native wait tests do not reconstruct a pending submission after Home recovery.
// Restart before the replacement's receipt. Only its committed start supersedes the old Stop.
test('a retained admission after Stop releases the next queued message without replay', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const f = await remote_fixture('after_stop');
  const envelope = {
    command_id: f.command.command_id,
    command_sequence: 1,
    created_at_vps_ms: 1,
    child_command: f.command,
  };
  f.database.write((tx) => {
    tx.run(
      "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id) VALUES(?,?,?,?,?,?,?,'waiting',1,?)",
      [
        f.command.command_id,
        f.reference.executor_incarnation,
        'write_prompt',
        'core',
        f.reference.child_id,
        f.command.turn!.turn_number,
        JSON.stringify(envelope),
        ORIGINAL_MAC_MACHINE_ID,
      ],
    );
    tx.run(
      'INSERT INTO recipient_delivery_commands SELECT ?,submission_id,attempt_id FROM recipient_deliveries WHERE submission_id=?',
      [f.command.command_id, 'core:sender'],
    );
  });
  void f.sending.catch(() => {});
  f.offline();
  const restarted = f.restore();
  try {
    resume_recipient_deliveries(restarted.core);
    expect(restarted.store.sender_message_outcome('core', 'sender')).toBeNull();
    // Retire only the old observer. The exact native command remains owned by recovery.
    await f.proxy.detach();
    await f.sending.catch(() => {});
    const { Deferred } = await import('../core/deferred.ts');
    const { text_message_content } = await import('../conversation/message_content.ts');
    const admitted = new Deferred<void>();
    const correction = restarted.core.send('core', text_message_content('offline correction'), {
      sender_label: 'Owner',
      sender_message_id: 'offline-correction',
      mode: 'steer',
      recording_receipt: {
        sender_id: '',
        submission_id: 'offline-correction',
        admitted: () => admitted.resolve(),
      },
    });
    await admitted.promise;
    expect(restarted.core.conversations.get('core')!.dispatch_blocked).toBe(true);
    const accept = (target: typeof f.command) =>
      f
        .finish(
          {
            command_id: target.command_id,
            child: f.reference,
            disposition: 'succeeded',
            result: {
              kind: 'prompt_accepted',
              composed_content_delivered: true,
              agent_acceptance_proven: true,
            },
          },
          target,
        )
        .catch(() => {}); // The original observer detached before the result.
    await accept(f.command);
    await vi.waitFor(() =>
      expect(restarted.store.sender_message_outcome('core', 'sender')?.payload.kind).toBe('prompt'),
    );
    expect((await correction).constructor.name).toBe('PromptDeliveryQueued');
    expect((await restarted.core.held_prompts('core')).map((row) => row.sender_message_id)).toEqual(
      ['offline-correction'],
    );
    expect(f.prompts).toHaveLength(1);
    expect(
      f.database.read((sql) =>
        sql.get<{ state: string }>('SELECT state FROM recipient_deliveries WHERE submission_id=?', [
          'core:sender',
        ]),
      )?.state,
    ).toBe('delivered');
    const { TurnEnded } = await import('../conversation/backends/contracts.ts');
    await restarted.core.take_backend_event(
      f.command.turn!,
      new TurnEnded({ ending: 'completed' }),
    );
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
    await accept(f.prompts[1]);
    await vi.waitFor(() =>
      expect(
        restarted.store.sender_message_outcome('core', 'offline-correction')?.payload.kind,
      ).toBe('prompt'),
    );
    expect(
      restarted.store
        .read_events_after('core', 0)
        .flatMap(({ payload }) => (payload.kind === 'prompt' ? [payload.sender_message_id] : [])),
    ).toEqual(['sender', 'offline-correction']);
    // Risk: a prompt that never ran goes to a blank agent after the machine process is replaced, or
    // its refused replay leaves the turn open and later messages get no answer. The core starts the
    // agent itself in the first path, and the replay starts it in the second path.
    await restarted.core.take_backend_event(
      f.prompts[1].turn!,
      new TurnEnded({ ending: 'completed' }),
    );
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    const set_session = (id: string | null) =>
      f.database.write((tx) =>
        tx.run("UPDATE conversations SET vendor_session_cursor=? WHERE conversation_id='core'", [
          id,
        ]),
      );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const path of ['core starts', 'replay starts']) {
      const placed = f.prompts.length + 1;
      set_session('saved');
      const home = f.restore(false);
      void home.send('never ran', `never-ran ${path}`).catch(() => {});
      await vi.waitFor(() => expect(f.prompts).toHaveLength(placed));
      expect((await home.send('held', `held ${path}`)).constructor.name).toBe(
        'PromptDeliveryQueued',
      );
      await home.core.shutdown({ deadline: performance.now() / 1000 + 2 });
      set_session(null);
      const turn = f.prompts.at(-1)!.turn!;
      const recover = vi.fn();
      const lost = f.restore(false, {
        turn,
        incarnation_current: path === 'replay starts',
        remote_recovery: { retire_replaced() {}, close_rewritten() {}, recover },
      });
      try {
        const turn_status = () =>
          lost.store
            .lifecycle_facts('core')
            .find((fact) => fact.kind === 'turn' && fact.turn_number === turn.turn_number)?.status;
        expect(turn_status()).toBe('intent');
        const content = text_message_content('never ran');
        const prompt = {
          turn_number: turn.turn_number,
          content,
          sender_content: content,
          sender_label: 'Owner',
          sender_message_count: 1,
          mode: 'queue' as const,
          model_change: null,
          reasoning_effort_change: null,
          reasoning_effort_is_set: false,
          automatic_compaction: false,
        };
        if (path === 'core starts')
          await lost.core.retire_replaced_remote_child(f.reference, {
            replaced_by: 'replacement',
            undelivered_prompt: prompt,
          });
        else {
          f.end_run();
          await lost.core.resume_undelivered_prompt(f.reference, prompt, { start_needed: true });
        }
        expect(turn_status()).toBe('unavailable');
        expect(lost.core.runtime_turn('core')).toBeNull();
        await lost.core.wait_until_quiescent();
        const rows = lost.store.read_events_after('core', 0).map(({ payload }) => payload);
        expect(rows.findLast((row) => row.kind === 'turn_ended')).toMatchObject({
          ending: 'failed',
          error_summary: expect.stringContaining('saved session identifier is missing'),
        });
        // One notice for the queue, also after the second refused replay.
        expect(
          rows.filter((row) => row.kind === 'system_notice').map((row) => row.notice_text),
        ).toEqual([expect.stringContaining('copy the words')]);
        expect(recover).not.toHaveBeenCalled();
        expect(f.prompts).toHaveLength(placed);
        const held = await lost.core.held_prompts('core');
        expect(held.map((row) => row.sender_message_id)).toEqual([`held ${path}`]);
        await lost.core.discard_held_prompt('core', held[0].held_prompt_id);
      } finally {
        await lost.core.shutdown({ deadline: performance.now() / 1000 + 2 });
      }
    }
    logged.mockRestore();
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});

async function queue_behind_first_prompt(options: { delivered: boolean } = { delivered: true }) {
  const { text_message_content } = await import('../conversation/message_content.ts');
  const f = await remote_fixture();
  const accept = (target: typeof f.command) =>
    f.finish(
      {
        command_id: target.command_id,
        child: f.reference,
        disposition: 'succeeded',
        result: {
          kind: 'prompt_accepted',
          composed_content_delivered: true,
          agent_acceptance_proven: true,
        },
      },
      target,
    );
  if (options.delivered) await accept(f.command);
  for (const [id, text] of [
    ['first-queued', 'check the build'],
    ['second-queued', 'then write the notes'],
  ])
    expect(
      (
        await f.core.send('core', text_message_content(text), {
          sender_label: 'Owner',
          sender_message_id: id,
        })
      ).constructor.name,
    ).toBe('PromptDeliveryQueued');
  return { ...f, accept };
}
const queued_ids = ['first-queued', 'second-queued'];
const held_ids = async (home: ReturnType<typeof setup>) =>
  (await home.core.held_prompts('core')).map((row) => row.sender_message_id);

// Risk: a queue saved behind a machine agent's turn is not read back after a home restart.
// Gap: the restart tests queue nothing, or restore the queue only through a Stop.
test('queued messages reach the retained session once and in order across two home restarts', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const { TurnEnded } = await import('../conversation/backends/contracts.ts');
  const f = await queue_behind_first_prompt();
  const first = f.restore(false);
  resume_recipient_deliveries(first.core);
  await first.core.shutdown({ deadline: performance.now() / 1000 + 2 });
  const second = f.restore(false);
  try {
    resume_recipient_deliveries(second.core);
    expect((await second.core.held_prompts('core')).map((row) => row.sender_message_id)).toEqual(
      queued_ids,
    );
    expect(f.prompts).toHaveLength(1);
    await second.core.take_backend_event(f.command.turn!, new TurnEnded({ ending: 'completed' }));
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
    const [, prompt] = f.prompts;
    expect(prompt.child).toEqual(f.reference);
    expect(JSON.stringify(prompt.arguments)).toMatch(/check the build.*then write the notes/);
    await f.accept(prompt);
    const delivered = () =>
      second.store
        .read_events_after('core', 0)
        .flatMap(({ payload }) => (payload.kind === 'prompt' ? [payload.sender_message_id] : []));
    await vi.waitFor(() => expect(delivered()).toEqual(['sender', ...queued_ids]));
    await second.core.wait_until_quiescent();
    expect(f.prompts).toHaveLength(2);
    expect(await second.core.held_prompts('core')).toEqual([]);
  } finally {
    await second.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});

// Risk: the hold for a lost session also holds the first messages of a conversation whose first
// launch failed, and that hold never clears. The new agent also needs its role text.
// The 'missing session' case below is the counterpart.
test('messages queued behind a failed first launch go out once and in order after a restart', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const f = await queue_behind_first_prompt({ delivered: false });
  // The machine saved that the launch failed, and the old home stopped before it read that.
  f.save_result({
    command_id: f.command.command_id,
    child: f.reference,
    disposition: 'refused',
    result: { error_type: 'BackendSpawnFailed', error_message: 'The agent did not start.' },
  });
  f.database.write((tx) =>
    tx.run(
      'INSERT INTO recipient_delivery_commands SELECT ?,submission_id,attempt_id FROM recipient_deliveries WHERE submission_id=?',
      [f.command.command_id, 'core:sender'],
    ),
  );
  f.end_run();
  const restarted = f.restore(false);
  try {
    expect(restarted.store.has_delivered_prompt('core')).toBe(false);
    resume_recipient_deliveries(restarted.core);
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
    const [, prompt] = f.prompts;
    expect(JSON.stringify(prompt.arguments)).toMatch(/Role.*check the build.*then write the notes/);
    // The old core's send stays open until its own launch answers, so nothing awaits it here.
    const accepted = f.accept(prompt);
    const delivered = () =>
      restarted.store
        .read_events_after('core', 0)
        .flatMap(({ payload }) => (payload.kind === 'prompt' ? [payload.sender_message_id] : []));
    await vi.waitFor(() => expect(delivered()).toEqual(queued_ids));
    expect(restarted.store.sender_message_outcome('core', 'sender')!.payload.kind).toBe(
      'prompt_delivery_refused',
    );
    await restarted.core.wait_until_quiescent();
    expect(f.prompts).toHaveLength(2);
    expect(await restarted.core.held_prompts('core')).toEqual([]);
    await Promise.all([accepted, f.accept(f.command)]);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});

// Risk: the restored queue sends a message that an earlier Stop must hold.
test('a restored queue sends nothing after a stop', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const { TurnEnded } = await import('../conversation/backends/contracts.ts');
  const { record_cancellation, finish_cancellation } =
    await import('../conversation/cancellations.ts');
  const f = await queue_behind_first_prompt();
  const cancel = record_cancellation(
    f.database,
    f.command.turn!,
    { ...f.reference, child_id: 'stopped' },
    'cancel',
    { reason: 'explicit_interrupt' },
    1,
  );
  finish_cancellation(f.database, cancel, 'uncertain', 2);
  f.store.transition_lifecycle('core', [
    {
      kind: 'attempt',
      identity: cancel.id,
      turn_number: f.command.turn!.turn_number,
      operation: 'cancel',
      status: 'unknown',
      provider_identity: cancel.id,
    },
  ]);
  const restarted = f.restore(false);
  try {
    resume_recipient_deliveries(restarted.core);
    await restarted.core.take_backend_event(
      f.command.turn!,
      new TurnEnded({ ending: 'completed' }),
    );
    await restarted.core.wait_until_quiescent();
    expect(f.prompts).toHaveLength(1);
    expect(await held_ids(restarted)).toEqual(queued_ids);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});

// Risk: a message with an uncertain result returns to the queue and blocks its conversation.
test('a restart leaves an uncertain message out of the queue and sends the next one', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const { TurnEnded } = await import('../conversation/backends/contracts.ts');
  const { uncertain_row } = await import('../conversation/runtime/messages.ts');
  const f = await queue_behind_first_prompt();
  f.store.append_events('core', [uncertain_row(f.state.held_prompts[0], 'queue')]);
  f.database.write((tx) =>
    tx.run('UPDATE conversation_held_prompts SET dispatching=1 WHERE position=0'),
  );
  const restarted = f.restore(false);
  try {
    resume_recipient_deliveries(restarted.core);
    expect(await held_ids(restarted)).toEqual(['second-queued']);
    await restarted.core.take_backend_event(
      f.command.turn!,
      new TurnEnded({ ending: 'completed' }),
    );
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
    const text = JSON.stringify(f.prompts[1].arguments);
    expect(text).toContain('then write the notes');
    expect(text).not.toContain('check the build');
    await f.accept(f.prompts[1]);
    await restarted.core.wait_until_quiescent();
    expect(f.prompts).toHaveLength(2);
    expect(await held_ids(restarted)).toEqual([]);
    expect(restarted.store.sender_message_outcome('core', 'first-queued')!.payload.kind).toBe(
      'prompt_delivery_uncertain',
    );
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});

// Risk: the queue goes to a new agent that has none of the history, or waits without a reason
// on the screen and without a way to take the words back.
test('a queue waits for a missing saved session with one notice, and its words stay editable', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const { text_message_content } = await import('../conversation/message_content.ts');
  const f = await queue_behind_first_prompt();
  f.end_run();
  const deadline = () => ({ deadline: performance.now() / 1000 + 2 });
  const notices = (home: typeof first) =>
    home.store
      .read_events_after('core', 0)
      .flatMap(({ payload }) => (payload.kind === 'system_notice' ? [payload.notice_text] : []));
  const first = f.restore(false);
  resume_recipient_deliveries(first.core);
  await vi.waitFor(() => expect(notices(first)).toHaveLength(1));
  await first.core.send('core', text_message_content('one more'), {
    sender_label: 'Owner',
    sender_message_id: 'third-queued',
  });
  await first.core.interrupt('core', { reason: 'explicit_interrupt' });
  await first.core.wait_until_quiescent();
  await first.core.shutdown(deadline());
  const second = f.restore(false);
  resume_recipient_deliveries(second.core);
  await second.core.wait_until_quiescent();
  expect(await held_ids(second)).toEqual([...queued_ids, 'third-queued']);
  expect(notices(second)).toEqual([
    expect.stringMatching(/saved session.*missing.*copy the words/),
  ]);
  const [edited, discarded] = await second.core.held_prompts('core');
  expect(
    await second.core.promote_held_prompt('core', edited.held_prompt_id, 'send_now', {
      reason: 'held_prompt_promotion',
    }),
  ).toMatchObject({ queue_position: 1 });
  expect(await second.core.discard_held_prompt('core', edited.held_prompt_id, true)).toBe(true);
  expect(await second.core.discard_held_prompt('core', discarded.held_prompt_id)).toBe(true);
  expect(await held_ids(second)).toEqual(['third-queued']);
  expect(f.prompts).toHaveLength(1);
  await second.core.shutdown(deadline());
  // The same saved session ID is back.
  f.database.write((tx) =>
    tx.run("UPDATE conversations SET vendor_session_cursor='saved' WHERE conversation_id='core'"),
  );
  const third = f.restore(false);
  try {
    resume_recipient_deliveries(third.core);
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
    expect(JSON.stringify(f.prompts[1].arguments)).toContain('one more');
    await f.accept(f.prompts[1]);
    await third.core.wait_until_quiescent();
  } finally {
    await third.core.shutdown(deadline());
    await f.close();
  }
});

// Risk: the agent process dies before its session ID is saved, and a new agent without the history
// gets the next message. The restart above has no dead agent. The control is the failed first launch.
test.each(['queued', 'direct'])(
  'a %s message does not reach a blank agent after the first agent died',
  async (path) => {
    const { NeedsRebind, TurnEnded, VendorSessionCursorRebound } =
      await import('../conversation/backends/contracts.ts');
    const f = await queue_behind_first_prompt();
    if (path === 'direct')
      for (const held of await f.core.held_prompts('core'))
        await f.core.discard_held_prompt('core', held.held_prompt_id);
    f.end_run();
    await f.core.take_backend_event(f.command.turn!, new TurnEnded({ ending: 'completed' }));
    const direct = path === 'direct' ? f.send('direct', 'direct') : null;
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
    await f.finish(
      {
        command_id: f.prompts[1].command_id,
        child: f.reference,
        disposition: 'refused',
        result: {
          error_type: NeedsRebind.name,
          error_message: 'The agent process ended.',
          failed_child_recovery: true,
        },
      },
      f.prompts[1],
    );
    try {
      if (direct !== null) {
        expect(await direct).toMatchObject({ refusal_reason: 'backend_did_not_start' });
        expect(f.prompts).toHaveLength(2);
        return;
      }
      const notices = () =>
        f.store
          .read_events_after('core', 0)
          .filter(({ payload }) => payload.kind === 'system_notice').length;
      await vi.waitFor(() => expect(notices()).toBe(1));
      await f.core.wait_until_quiescent();
      expect(await held_ids(f)).toEqual(queued_ids);
      expect(f.prompts).toHaveLength(2);
      // The ID returns while the home runs, and the queue continues without another message.
      await f.core.take_backend_event(
        null,
        new VendorSessionCursorRebound({ vendor_session_cursor: 'saved' }),
        { conversation_id: 'core' },
      );
      await vi.waitFor(() => expect(f.prompts).toHaveLength(3));
      expect(JSON.stringify(f.prompts[2].arguments)).toMatch(
        /check the build.*then write the notes/,
      );
      await f.accept(f.prompts[2]);
      await f.core.wait_until_quiescent();
      expect(notices()).toBe(1);
    } finally {
      await f.close();
    }
  },
);

// A steer can outlive the Home observer without a pending first-prompt reservation.
// Its exact command link must settle the original input after reconstruction.
test('a retained prompt observer preserves the terminal refusal already recorded by recovery', async () => {
  const { decode_recipient_message } =
    await import('../message_delivery/data/recipient_deliveries.ts');
  const { refused_row } = await import('../conversation/runtime/messages.ts');
  const { PromptDeliveryRefusalReason } = await import('../conversation/contracts.ts');
  const f = await remote_fixture('after_stop');
  const envelope = {
    command_id: f.command.command_id,
    command_sequence: 1,
    created_at_vps_ms: 1,
    child_command: f.command,
  };
  f.database.write((tx) => {
    tx.run(
      "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id) VALUES(?,?,?,?,?,?,?,'waiting',1,?)",
      [
        f.command.command_id,
        f.reference.executor_incarnation,
        'write_prompt',
        'core',
        f.reference.child_id,
        f.command.turn!.turn_number,
        JSON.stringify(envelope),
        ORIGINAL_MAC_MACHINE_ID,
      ],
    );
    tx.run(
      'INSERT INTO recipient_delivery_commands SELECT ?,submission_id,attempt_id FROM recipient_deliveries WHERE submission_id=?',
      [f.command.command_id, 'core:sender'],
    );
  });
  void f.sending.catch(() => {});
  f.offline();
  const restarted = f.restore();
  try {
    await f.proxy.detach();
    await f.sending.catch(() => {});
    const payload = f.database.read((sql) =>
      sql.get<{ payload: string }>(
        'SELECT payload FROM recipient_deliveries WHERE submission_id=?',
        ['core:sender'],
      ),
    )!.payload;
    // Recovery wins the local receipt race before the retained native observer writes.
    restarted.store.append_events('core', [
      refused_row(
        f.database.read((sql) => decode_recipient_message(sql, 'core', payload)),
        'queue',
        PromptDeliveryRefusalReason.write_to_backend_failed,
      ),
    ]);
    await f
      .finish({
        command_id: f.command.command_id,
        child: f.reference,
        disposition: 'refused',
        result: { error_type: 'PromptWriteRefused', error_message: 'input did not arrive' },
      })
      .catch(() => {});
    await vi.waitFor(() =>
      expect(restarted.core.conversations.get('core')!.reserved_turn).toBeNull(),
    );
    expect(
      restarted.store
        .read_events_after('core', 0)
        .filter(
          (event) =>
            'sender_message_id' in event.payload && event.payload.sender_message_id === 'sender',
        ),
    ).toHaveLength(1);
    expect(restarted.core.conversations.get('core')!.dispatch_blocked).toBe(true);
    expect(f.prompts).toHaveLength(1);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});

test('a recovered steer settles from its exact late native result without resending', async () => {
  const { LateSteer } = await import('./home_remote_child.ts');
  const { link_recipient_command } =
    await import('../message_delivery/data/recipient_deliveries.ts');
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const { text_message_content } = await import('../conversation/message_content.ts');
  const f = await remote_fixture();
  await f.finish({
    command_id: f.command.command_id,
    child: f.reference,
    disposition: 'succeeded',
    result: {
      kind: 'prompt_accepted',
      composed_content_delivered: true,
      agent_acceptance_proven: true,
    },
  });
  let steer_command: WireValue<'ChildCommand'> | null = null;
  let calls = 0;
  f.on_steer(async (command) => {
    calls++;
    steer_command = command;
    const envelope = {
      command_id: command.command_id,
      command_sequence: 2,
      created_at_vps_ms: 2,
      child_command: command,
    };
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id) VALUES(?,?,'steer','core',?,1,?,'delivered',2,?)",
        [
          command.command_id,
          f.reference.executor_incarnation,
          f.reference.child_id,
          JSON.stringify(envelope),
          ORIGINAL_MAC_MACHINE_ID,
        ],
      );
      link_recipient_command(tx, command.command_id, 'steer');
    });
    return new LateSteer(new Promise(() => {}));
  });
  expect(
    (
      await f.core.send('core', text_message_content('late correction'), {
        sender_label: 'Owner',
        sender_message_id: 'recovered-steer',
        mode: 'steer',
      })
    ).constructor.name,
  ).toBe('PromptDeliveryUncertain');
  const command = steer_command!;
  const restarted = f.restore(false);
  try {
    resume_recipient_deliveries(restarted.core);
    expect(f.mailbox.late_steers_left_by_a_restart()).toEqual([]);
    const outcome = {
      command_id: command.command_id,
      child: f.reference,
      disposition: 'succeeded' as const,
      result: { kind: 'steer_accepted', composed_content_delivered: true },
    };
    const result = { command_id: command.command_id, child_outcome: outcome, model_list: null };
    f.database.write((tx) =>
      tx.run("UPDATE executor_commands SET state='finished',outcome_json=? WHERE command_id=?", [
        JSON.stringify(result),
        command.command_id,
      ]),
    );
    await f.mailbox.publish_settlements([
      [
        {
          command_id: command.command_id,
          command_sequence: 2,
          created_at_vps_ms: 2,
          child_command: command,
        },
        result,
      ],
    ]);
    await vi.waitFor(() =>
      expect(restarted.store.sender_message_outcome('core', 'recovered-steer')?.payload.kind).toBe(
        'prompt',
      ),
    );
    expect(calls).toBe(1);
    expect(f.prompts).toHaveLength(1);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await f.close();
  }
});
