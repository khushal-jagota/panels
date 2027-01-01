import { role_text } from './agent_instructions.ts';
import {
  WORKER_ROLE_TEXT,
  manager_role_text,
  chief_role_text,
} from '../runtime/logic/conversation_start_resolution.ts';
import { native_message_content } from './backend_events.ts';
import { sender_labeled_composed_message_content } from '../conversation/message_content.ts';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  accept,
  create,
  fixture,
  fixture_path,
  propose,
  read,
  start_step,
} from '../tests/ticket_fixture.ts';
import { is_notice_submission, pre_dispatch_validate } from '../needs/data.ts';
import { report_ticket_turns } from '../tickets/turn_reports.ts';
import { copy_sent_back_files } from '../tickets/sent_back_copies.ts';
import { add_decision_note, decision_notes } from '../tickets/data/step_attempts.ts';
import { deployment_participants } from '../conversation/deploy_interruptions/participants.ts';
import { PromptDispatchDecision } from '../conversation/contracts.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { executor_remote_recovery } from '../lifecycle/production.ts';
import { OWNER } from '../core/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { start_ready_worker_step } from '../runtime/worker_step_start.ts';
import { Mover } from '../needs/mover.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { restart_worker } from '../tickets/worker_restart.ts';
import { apply } from '../tickets/core/apply.ts';
import { delete_ticket } from '../tickets/deletion.ts';
import { create_manager, read_unwritten_frame } from '../managers/data.ts';
import { delete_manager } from '../managers/service.ts';
import { TestClock } from '../core/clock.ts';
import { for_every_built_in_backend, registry_of_factories } from '../drivers/testing/registry.ts';
import type {
  BackendChildFactory,
  BackendEventValue,
  ChildReference,
} from '../conversation/backends/contracts.ts';
import { PromptAttachmentUnsupported } from '../conversation/backends/contracts.ts';
import { PromptDeliveryRefused } from '../conversation/contracts.ts';
import { error_outcome } from './machine/runner/logic/outcomes.ts';
import { admit_remote_turn } from '../conversation/runtime/remote_turn.ts';
import { COMMAND_POLL_HOLD_SECONDS, MAX_ENVELOPE_BYTES } from './configuration.ts';
import { MachinePresenceService } from './home_presence.ts';
import { SqliteCommandMailbox } from './home_mailbox.ts';
import { MailboxStallSource, repeat_stop, tracked_waits } from './data/mailbox.ts';
import { MachineRuns } from './home_runs.ts';
import type { WireValue } from './contracts.ts';
import { accept_lease_in_transaction } from './home_presence_store.ts';
import { decode_value, ExecutorValidationError } from './protocol.ts';
import { machine_lease_request } from '../machines/fixture.ts';
import { read_unresolved_turns } from '../conversation/deploy_interruptions/capture.ts';
import { recover_conversations } from '../conversation/deploy_interruptions/coordinator.ts';
import { import_captured_turns } from '../conversation/deploy_interruptions/data.ts';
import { set_phase } from '../conversation/runtime/state.ts';
import { link_message_command } from '../message_delivery/data/messages.ts';
import type { Database } from '../core/database/contracts.ts';
import type { ConversationCoreOptions } from '../conversation/runtime/contracts.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { MessageImage, MessageText } from '../conversation/message_content.ts';
import type { MessageContent } from '../conversation/message_content.ts';

const limits = vi.hoisted(() => ({ wait: 10 }));
vi.mock('../runtime/configuration.ts', () => ({
  get FORCED_STOP_WAIT_SECONDS() {
    return limits.wait;
  },
}));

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
  const mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
  });
  let damaged = true;
  const runs = new MachineRuns(database, presence, mailbox, () => {
    if (damaged) throw SyntaxError('private text');
    return true;
  });
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(runs.memory_choice()).toEqual({});
    expect(runs.memory_choice()).toEqual({});
    expect(warning).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warning.mock.calls)).not.toContain('private text');
  } finally {
    warning.mockRestore();
  }
  damaged = false;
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
    tx.run(`INSERT INTO managers(id,title,unwritten_frame,project_id,manager_backend,manager_model,
      manager_reasoning_effort,created_at,updated_at)
      VALUES ('m_existing','Manager','Grow ferns.','project_vylo','codex','sample-primary','high',1,1)`);
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id,machine_id) VALUES ('manager_m_existing','manager-conversation',?)",
      [ORIGINAL_MAC_MACHINE_ID],
    );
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
        memory_enabled: true,
        manager_frame: 'Grow ferns.',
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

    // The home keeps what a Manager is for until the machine code says that it is in the files.
    // Older machine code starts the Manager and does not say it.
    const unwritten = () => database.read((sql) => read_unwritten_frame(sql, 'm_existing'));
    expect(unwritten()).toBe('Grow ferns.');
    for (const [command_id, result, kept] of [
      ['older-start', {}, 'Grow ferns.'],
      ['written-start', { manager_frame_written: true }, ''],
    ] as [string, WireValue<'CommandOutcome'>['result'], string][]) {
      const { arguments: sent } = start as { arguments: WireValue<'StartRun'> };
      const skills = sent.canonical_skill_snapshot;
      expect(await runs.put({ ...start, command_id })).toBe(true);
      expect(
        (await mailbox.poll(identity, 0, 0)).commands.at(-1)!.child_command!.arguments,
      ).toEqual(sent);
      const child_outcome = {
        command_id,
        child: start.child,
        disposition: 'succeeded' as const,
        result,
      };
      const reply = await mailbox.record_results(identity, {
        outcomes: [{ command_id, child_outcome, model_list: null }],
      });
      expect(reply.recorded).toEqual([command_id]);
      expect(unwritten()).toBe(kept);
      // An answered start keeps all but the text of its skills, which made most of the row.
      expect(skills.sources).not.toEqual([]);
      expect(runs.start_command(child.reference)).toEqual({
        ...start,
        command_id,
        arguments: { ...sent, canonical_skill_snapshot: { ...skills, sources: [] } },
      });
      // The same start is still the same after its answer, and another one still is not.
      expect(await runs.put({ ...start, command_id })).toBe(true);
      await expect(
        runs.put({
          ...start,
          command_id,
          arguments: { ...sent, vendor_session_cursor: 'other' },
        } as typeof start),
      ).rejects.toThrow('command identity reused with different content');
    }
  } finally {
    const stop = { deadline: performance.now() / 1000 + 2 };
    await Promise.all([runs.stop(stop), presence.stop(stop), mailbox.stop(stop)]);
    await Promise.all([runs.settled(), presence.settled(), mailbox.settled()]);
  }
});

// A missing attachment must fail before it can reconstruct drains or observe a lease.
test('run startup refuses missing conversations before effects', async () => {
  const { database, reads, writes } = observe(fixture());
  const mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
  });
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
  const mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
  });
  const runs = new MachineRuns(database, presence, mailbox);
  const emit = vi.spyOn(core, 'emit_answer');
  const unused = async () => {
    throw new Error('No other core callback belongs to answer admission');
  };
  runs.conversations = {
    emit_answer: core.emit_answer.bind(core),
    retire_replaced_remote_child: unused,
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
async function remote_fixture(
  scenario: 'normal' | 'early' | 'after_stop' = 'normal',
  content?: MessageContent,
) {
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
  const cancels: WireValue<'ChildCommand'>[] = [];
  let steer = async (
    _command: WireValue<'ChildCommand'>,
  ): Promise<WireValue<'CommandOutcome'> | 'no_answer' | null> => {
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
      if (command.operation === 'cancel_running_turn') cancels.push(command);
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
    takes_agent_access: () => true,
    change_access: async () => null,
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
  /** The agents of conversations other than 'core', each in its first turn. */
  const others = new Map<string, ChildReference>();
  const next_child = (options: Parameters<BackendChildFactory>[0]) => {
    const { conversation_id } = options.resolved_start;
    if (conversation_id !== 'core') {
      const other = { ...reference, child_id: conversation_id, conversation_id };
      others.set(conversation_id, other);
      return new MachineRemoteChild(other, commands, skill_snapshot);
    }
    if (started) return new MachineRemoteChild(reference, commands, skill_snapshot);
    started = true;
    return proxy;
  };
  const factory = Object.assign(next_child, {
    recover: ({ conversation_id }: ChildReference) =>
      others.has(conversation_id)
        ? new MachineRemoteChild(others.get(conversation_id)!, commands, skill_snapshot)
        : new MachineRemoteChild(reference, commands, skill_snapshot, {
            pending_prompt: retained_pending,
          }),
    retained_runs: () => [
      ...[...others.values()].map(
        (other) =>
          new RetainedBackendRun({
            reference: other,
            turn: { conversation_id: other.conversation_id, turn_number: 1 },
            delivery_uncertain: false,
            retirement_confirmed: false,
            incarnation_current: true,
          }),
      ),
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
    // As `areas.ts` joins the record to Tickets.
    record: {
      ...deployment_participants('/no-captured-turns'),
      transaction_participant: (tx, transition) => report_ticket_turns(tx, transition, 100),
      pre_dispatch_validate: (tx, sender_message_id, now) =>
        new PromptDispatchDecision({
          sender_message_id,
          is_manager_notice: is_notice_submission(sender_message_id),
          suppression_reason: pre_dispatch_validate(tx, sender_message_id, now),
        }),
    },
  });
  const mailbox = new SqliteCommandMailbox(f.database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(f.database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
  });
  const runs = new MachineRuns(f.database, presence, mailbox);
  runs.conversations = f.core;
  if (early_result) {
    const { ConversationStartRequest } = await import('../conversation/contracts.ts');
    await f.core.start_conversation(
      new ConversationStartRequest({
        account_id: null,
        conversation_id: 'core',
        model: '',
        workspace_folder: '/workspace',
      }),
    );
  } else await f.start();
  if (scenario === 'after_stop') {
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
  const sending = content
    ? f.core.send('core', content, {
        mode: 'queue',
        sender_label: 'Owner',
        sender_message_id: 'sender',
      })
    : f.send();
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
          target.child.conversation_id,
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
        remote_recovery?: ConversationCoreOptions['remote_recovery'];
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
    cancels,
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
  const mailbox = new SqliteCommandMailbox(f.database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(f.database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
  });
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
// proves that a refusal leaves a newer turn intact. The branch reads no sender and no backend identity.
test('a no-turn steer refusal waits for the real ending before the core ends the turn', async () => {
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
          sender_label: 'Owner',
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
});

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

/**
 * A home with one Mac over the real mailbox, presence and runs. The Mac keeps every stop, so a
 * test decides how it ends.
 */
async function home_with_a_mac(restarted?: { database: Database; clock_skew: number }) {
  const database = restarted?.database ?? restart_ticket_database();
  if (!restarted)
    database.write((tx) =>
      tx.run('INSERT INTO conversation_runtime_epoch VALUES (1,?)', ['test-runtime']),
    );
  const mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  let clock_skew = restarted?.clock_skew ?? 0;
  let line_skew = 0;
  const presence = new MachinePresenceService(database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
    clock: () => Date.now() + clock_skew,
  });
  const runs = new MachineRuns(database, presence, mailbox);
  const factory = runs.as_factory();
  const f: ReturnType<typeof setup> = setup({
    restart_of: database,
    core: {
      remote_recovery: executor_remote_recovery(database, () => f.core),
      backend_registry: registry_of_factories(for_every_built_in_backend(() => factory)),
      monotonic_now: () => performance.now() / 1000 + line_skew,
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
  let poll_seconds = COMMAND_POLL_HOLD_SECONDS;
  let after = 0;
  let away = restarted !== undefined;
  const started_programs: string[] = [];
  let last_start: WireValue<'StartRun'>;
  let last_prompt = '';
  const held_stops: WireValue<'ChildCommand'>[] = [];
  /** What the Mac says in the place of a success. */
  const answers: Partial<
    Record<string, Pick<WireValue<'CommandOutcome'>, 'disposition' | 'result'>>
  > = {};
  /** The Mac takes commands, but its process ends before it runs them. */
  const crash = { taking: false, taken: 0 };
  /** Old processes that the Mac still finds. */
  const leftovers: NonNullable<WireValue<'LeaseRequest'>['cleanup_uncertainties']> = [];
  const run_poll_loop = async () => {
    while (polling) {
      if (away) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        continue;
      }
      const reply = await mailbox.poll(identity, after, poll_seconds);
      if (!reply.commands.length) continue;
      const outcomes: WireValue<'CommandOutcomeReport'>['outcomes'] = [];
      for (const envelope of reply.commands) {
        after = Number(envelope.command_sequence);
        const command = envelope.child_command;
        if (command == null) continue;
        if (crash.taking) {
          crash.taken++;
          continue;
        }
        if (command.arguments.kind === 'start') last_start = command.arguments;
        if (command.arguments.kind === 'write_prompt') {
          const { content, sender_content, sender_label } = command.arguments;
          last_prompt = JSON.stringify(
            sender_labeled_composed_message_content(
              native_message_content(content),
              native_message_content(sender_content),
              sender_label,
            ),
          );
        }
        if (command.operation === 'start') started_programs.push(command.child.conversation_id);
        if (command.operation === 'stop') held_stops.push(command);
        if (command.operation === 'stop' && !answers.stop) continue;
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
            ...answers[command.operation],
          } as WireValue<'CommandOutcome'>,
          model_list: null,
        });
      }
      if (outcomes.length) await mailbox.record_results(identity, { outcomes });
    }
  };
  // The Mac proves a stop with a child_stopped item, not a command result.
  const prove_stop = async (stop: WireValue<'ChildCommand'>) => {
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
  };
  let poll_loop: Promise<void> = Promise.resolve();
  close_restart_fixture = async () => {
    polling = false;
    limits.wait = 10;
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
  presence.leased = () => runs.stop_revoked_agents();
  presence.incarnation_replaced = (replaced, current) =>
    runs.incarnation_replaced(replaced, current);
  const lease = (staff_command?: boolean, personal_skills?: boolean) =>
    presence.accept_lease({
      ...(staff_command ? { staff_command } : {}),
      ...(personal_skills ? { personal_skills } : {}),
      identity,
      process_id: 4242,
      mac_wall_clock_ms: Date.now(),
      queue_depth: 0,
      oldest_item_age_ms: null,
      waiting_conversations: [],
      waiting_conversations_truncated: false,
      working_turns: [],
      admission_stopped: false,
      cleanup_uncertainties: [...leftovers],
      driver_kinds: ['codex', 'claude'],
    });
  if (!restarted) await lease();
  poll_loop = run_poll_loop();
  const step_options = {
    connect_database: () => f.database,
    conversation_system: f.core,
    worker_type_registry: configured_worker_type_registry(),
    now: () => 100,
  };
  return {
    f,
    runs,
    mailbox,
    identity,
    held_stops,
    prove_stop,
    last_start: () => last_start,
    last_prompt: () => last_prompt,
    lease,
    /** Ends with a failure of the Mac. A test races it, so it hears of one while it waits. */
    poll_loop,
    answers,
    leftovers,
    /** Ends the process of the Mac after it took the commands of `work`, before it ran them. */
    async crash_after_taking(work: () => Promise<unknown>) {
      const saved_position = after;
      // Short polls, so that the next process does not wait for the open poll of this one.
      poll_seconds = 0.05;
      Object.assign(crash, { taking: true, taken: 0 });
      void work().catch(() => {});
      // The start and the first message. The home sends a message that was not taken again.
      await vi.waitFor(() => expect(crash.taken).toBe(2), 10_000);
      // Its next process polls from the saved position, and finds commands that never ran.
      after = saved_position;
      crash.taking = false;
      identity.executor_incarnation = randomUUID();
      identity.connection_generation = (identity.connection_generation ?? 0) + 1;
      await lease();
    },
    /** The conversations whose programs the Mac started, in order. */
    started_programs,
    stop_fetching() {
      away = true;
    },
    leave() {
      away = true;
      clock_skew += 600_000;
    },
    pass_line_time(seconds: number) {
      line_skew += seconds;
    },
    now_ms: () => Date.now() + clock_skew,
    /** The real mover, over the real line of starts. */
    mover() {
      f.core.start_admission.configure_destinations(() => presence.is_present());
      mailbox.start_admission = f.core.start_admission;
      return new Mover({
        database,
        clock: new TestClock('2026-07-04T10:00:00+00:00'),
        conversation_system: f.core,
        assert_database_owned() {},
        workspace_context: {
          db_path: f.database_path,
          workspace_root: dirname(f.database_path),
        },
        steps: step_options,
      });
    },
    /** A second home process on the same database. The Mac is still away. */
    async restart_home() {
      await close_restart_fixture!();
      return home_with_a_mac({ database, clock_skew });
    },
    async come_back() {
      away = false;
      await lease();
    },
    ticket(manager_id?: string, brief = 'Agreed brief.') {
      const ticket = create(f.database, { now: 100, manager_id, brief });
      f.database.write((tx) => {
        tx.run("UPDATE tickets SET locale='external',machine_id=? WHERE id=?", [
          ORIGINAL_MAC_MACHINE_ID,
          ticket.id,
        ]);
        tx.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE ticket_id=?", [
          ticket.id,
        ]);
      });
      return ticket;
    },
    start(ticket_id: string) {
      // The line of starts is not under test here, and its pause would hold the second start.
      Object.assign(f.core.start_admission, { try_start: () => true, transfer: () => true });
      return start_ready_worker_step(ticket_id, step_options);
    },
  };
}

// Risk: starts that wait in the mailbox lose their places in an absence, new ones take them and
// wait behind the old ones for ever, or all waiting decisions of the User start at the same time.
// Only the real mailbox, presence and runs show the order after a return.
test('after an absence, starts with a turn go first, then his decisions, then automatic work', async () => {
  for (const home_restarts of [false, true]) {
    let mac = await home_with_a_mac();
    let mover = mac.mover();
    const { database } = mac.f;
    const names = new Map<string, string>();
    const ticket = (name: string, decided_at?: number) => {
      const { id } = mac.ticket();
      names.set(id, name);
      if (decided_at !== undefined)
        database.write((tx) => {
          tx.run(
            "INSERT INTO api_operations(ticket_id,operation_id,actor_kind,actor_id,command_json,receipt_json,created_at) VALUES (?,?,'owner','owner','{}','{}',?)",
            [id, `decide-${id}`, decided_at],
          );
          add_decision_note(tx, id, { operation_id: `decide-${id}`, text: 'Go on.' });
        });
      return id;
    };
    const waiting = () =>
      database.read((sql) =>
        sql.all("SELECT 1 FROM executor_commands WHERE state='waiting' AND operation='start'"),
      ).length;
    // One pass of the mover for each second. A start that got no place answers before the next
    // pass, so the order does not depend on the speed of the test machine.
    const asking = () =>
      [...(mover as unknown as { in_flight: Map<string, unknown> }).in_flight.keys()].filter(
        (key) => read(database, key.replace('ticket:', '')).step_attempt?.state === 'queued',
      );
    const passes = async (count: number) => {
      for (let pass = 0; pass < count; pass++) {
        mac.pass_line_time(1);
        await mover.poll_once();
        await vi.waitFor(() => expect(asking()).toEqual([]), 10_000);
      }
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // The open poll still takes the first command. Then the Mac fetches nothing more.
      mac.stop_fetching();
      ticket('fetched');
      await vi.waitFor(async () => {
        await passes(1);
        expect(mac.started_programs).toHaveLength(1);
      }, 20_000);
      for (const name of ['placed', 'placed']) ticket(name);
      await vi.waitFor(async () => {
        await passes(1);
        expect(waiting()).toBe(2);
      }, 20_000);
      mac.pass_line_time(20 * 60);
      mac.f.core.start_admission.poll_delay(1);
      expect(logged.mock.calls.flat().join()).toMatch(/did not fetch its command from the mailbox/);
      mac.leave();
      for (const name of ['automatic', 'automatic']) ticket(name);
      for (const name of ['decided', 'decided']) ticket(name, Math.floor(mac.now_ms() / 1000));
      await passes(2);
      if (home_restarts) {
        mac = await mac.restart_home();
        mover = mac.mover();
      }
      // The return gives the free places to others before the Mac fetches a command.
      await mac.lease();
      await passes(3);
      // Also his decisions, because they waited for the Mac.
      expect(waiting()).toBeLessThanOrEqual(3);
      /** The kinds of programs that the Mac started after its return, in order. */
      const order = () =>
        mac.started_programs.slice(home_restarts ? 0 : 1).map((id) => {
          const row = database.read((sql) =>
            sql.get<{ ticket_id: string }>(
              'SELECT ticket_id FROM ticket_conversations WHERE conversation_id=?',
              [id],
            ),
          );
          return names.get(row!.ticket_id);
        });
      await mac.come_back();
      await vi.waitFor(async () => {
        await passes(1);
        expect(waiting()).toBe(0);
        expect(order()).toHaveLength(6);
      }, 20_000);
      expect(order()).toEqual(['placed', 'placed', 'decided', 'decided', 'automatic', 'automatic']);
      // While the Mac is there, his decision does not wait for the pause after another start.
      ticket('automatic');
      ticket('decided now', Math.ceil(mac.now_ms() / 1000));
      await passes(1);
      await vi.waitFor(() =>
        expect(order().slice(-2).sort()).toEqual(['automatic', 'decided now']),
      );
    } finally {
      logged.mockRestore();
      await close_restart_fixture!();
      close_restart_fixture = undefined;
    }
  }
}, 60_000);

// Risk: unit fakes reuse the same retained-run object across calls, hiding identity bugs in
// confirm_killed_source when restarting a running Mac Ticket through ExecutorStore.retained_runs().
// The same machine then does not stop the next Worker. Only the real mailbox, presence and runs
// together show that a delete takes its rights, repeats its stop and still accepts a late proof.
test('restart-worker completes through admitted_runs when an upgrade adds a conflicting standard skill', async () => {
  const mac = await home_with_a_mac();
  const { f, runs, mailbox, identity, held_stops, prove_stop, lease } = mac;
  const check_restart = async () => {
    const own =
      'Regular Staff keeps /work/Panels/staff and staff records. Run `staff ticket show` or `panels ticket show`.';
    // Even in the first block, only the program's header is an instruction.
    for (const header of [WORKER_ROLE_TEXT, manager_role_text(''), chief_role_text('')]) {
      const start = header + '\n' + own;
      expect(role_text(start, true)).toContain(own);
      expect(role_text(start, true)).toContain('staff subagent start');
      expect(role_text(start, false)).toContain(own);
      expect(role_text(start, false)).toContain('panels subagent start');
    }
    const ticket = mac.ticket(undefined, own);
    const line =
      'Run `panels --help` for the commands of your role, and `--help` on a command for its inputs. Use `--json` when you need structured data. Commands that take text read it from stdin, `--message` or `--body-file`.';
    const current =
      'To reach another agent, use `staff send-message` with `--chief`, `--manager <id>` or `--ticket <id>`. Do not answer an acknowledgement.';
    const changed = line + ' Keep this edit.';
    const saved = [
      '---',
      'name: panels',
      'description: Example',
      '---',
      line,
      current,
      changed,
      own,
    ].join('\r\n');
    const custom = saved.replace('name: panels', 'name: panels-extra');
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO managed_skills(skill_name,source_text,updated_at) VALUES ('panels-extra',?,1)",
        [custom],
      );
      tx.run("UPDATE managed_skills SET source_text=?,updated_at=1 WHERE skill_name='panels'", [
        saved,
      ]);
      tx.run(
        "INSERT INTO watch_scripts(id,actor_kind,actor_id,name,text,every_seconds,created_at) VALUES ('one','ticket',?,'example',?,60,1)",
        [ticket.id, own],
      );
    });
    const check_text = (command: string) => {
      const start = mac.last_start();
      const sources = start.canonical_skill_snapshot.sources;
      expect(sources.find((s) => s.skill_name === 'panels-extra')?.source_text).toBe(custom);
      const expected =
        command === 'staff'
          ? saved.replace('panels --help', 'staff --help')
          : saved.replace('staff send-message', 'panels send-message');
      expect(sources.find((s) => s.skill_name === 'panels')?.source_text).toBe(expected);
      expect(start.resolved_start.role_materials?.role_text).toContain(expected);
      expect(start.resolved_start.role_materials?.role_text).toContain(command + ' ticket propose');
      expect(mac.last_prompt()).toContain(command + ' ticket show');
      expect(mac.last_prompt()).toContain(own);
      expect(
        f.database.read((sql) =>
          sql.get("SELECT source_text FROM managed_skills WHERE skill_name='panels'"),
        ),
      ).toEqual({ source_text: saved });
      expect(
        f.database.read((sql) => sql.get("SELECT text FROM watch_scripts WHERE id='one'")),
      ).toEqual({ text: own });
    };
    // The first start publishes the personal version. The next release adds a standard one.
    const source = (name: string, body: string) =>
      `---\nname: ${name}\ndescription: Example\n---\n${body}\n`;
    const personal = source('report', 'Personal');
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO personal_skills (name,source_text,files,computer,source_machine) VALUES ('report',?,'[]','Test',?)",
        [personal, ORIGINAL_MAC_MACHINE_ID],
      ),
    );
    await lease(false, true);
    const initial = await mac.start(ticket.id);
    expect(initial.started).toBe(true);
    check_text('panels');
    expect(mac.last_start().canonical_skill_snapshot.sources).toContainEqual(
      expect.objectContaining({ skill_name: 'report', personal: true, source_text: personal }),
    );
    const standard = source('Report', 'Standard');
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO managed_skills(skill_name,source_text,updated_at) VALUES ('Report',?,0)",
        [standard],
      );
      // Bad rows and an escaped body too big for the mailbox must not hide a later good skill.
      for (const [name, text, files] of [
        ['bad-text', 'missing frontmatter', '[]'],
        ['bad-files', source('bad-files', 'body'), '{}'],
        [
          'bad-path',
          source('bad-path', 'body'),
          '[{"path":"../file","content":"","executable":false}]',
        ],
        ['bad-mode', source('bad-mode', 'body'), '[{"path":"file","content":"","executable":7}]'],
        ['large', source('large', '\t'.repeat(MAX_ENVELOPE_BYTES / 2 - 100)), '[]'],
        ['small', source('small', 'Keep'), '[]'],
      ] as const)
        tx.run(
          "INSERT INTO personal_skills (name,source_text,files,computer,source_machine) VALUES (?,?,?,'Test',?)",
          [name, text, files, ORIGINAL_MAC_MACHINE_ID],
        );
    });
    const first_conversation_id = read(f.database, ticket.id).conversation_id!;
    expect(first_conversation_id).toBeTruthy();
    expect(await f.core.is_running(first_conversation_id)).toBe(true);
    // Without the proof of the stop, a restart waits and starts no second Worker.
    const restarting = restart_worker(f.core, f.database, OWNER, ticket.id, { now: () => 101 });
    await vi.waitFor(() => expect(held_stops).toHaveLength(1));
    await lease(true, true);
    expect((await mac.start(ticket.id)).started).toBe(false);
    expect(read(f.database, ticket.id).conversation_id).toBe(first_conversation_id);
    await prove_stop(held_stops[0]!);
    const restarted = await restarting;
    expect(restarted).toMatchObject({
      ticket_id: ticket.id,
      killed_conversation_id: first_conversation_id,
      killed_conversation_looked_running: true,
      step_queued: true,
      step_waits_for: null,
    });
    expect((await mac.start(ticket.id)).started).toBe(true);
    check_text('staff');
    const delivered = mac.last_start().canonical_skill_snapshot.sources;
    expect(delivered.filter((s) => s.skill_name.toLowerCase() === 'report')).toEqual([
      { skill_name: 'Report', source_text: standard },
    ]);
    expect(delivered.filter((s) => s.personal).map((s) => s.skill_name)).toEqual(['small']);
    expect(runs.missing_skills).toEqual(['large']);
    expect(
      f.database.read((sql) =>
        sql.get("SELECT source_text FROM personal_skills WHERE name='report'"),
      ),
    ).toEqual({ source_text: personal });
    const next_conversation_id = read(f.database, ticket.id).conversation_id;
    expect(next_conversation_id).toBeTruthy();
    expect(next_conversation_id).not.toBe(first_conversation_id);
    expect(restarted.conversation_id).toBeNull();
    expect(await f.core.is_running(first_conversation_id)).toBe(false);
    expect(await f.core.is_running(next_conversation_id!)).toBe(true);

    // A delete does not need the proof. The agent that is left has no rights from then on.
    limits.wait = 0.2;
    const gone = vi.fn();
    runs.revoked_agent_gone = gone;
    await delete_ticket(
      { database: f.database, conversations: f.core, principal: OWNER, id: ticket.id },
      null,
      () => 102,
    );
    await vi.waitFor(() => expect(held_stops).toHaveLength(2));
    const { child } = held_stops[1]!;
    expect(child.conversation_id).toBe(next_conversation_id);
    expect(() => runs.authority(child)).toThrow('child has no VPS assignment');
    const assignment = () =>
      f.database.read((sql) =>
        sql.get<{ revoked_at_ms: number | null; closed_at_ms: number | null }>(
          'SELECT revoked_at_ms,closed_at_ms FROM executor_child_assignments WHERE child_id=?',
          [child.child_id],
        ),
      );
    expect(assignment()).toEqual({ revoked_at_ms: 102_000, closed_at_ms: null });

    // One stop is open at a time. After a failure, a lease repeats it, but not in the same minute.
    const stops = () =>
      f.database.read((sql) =>
        sql
          .all<{ state: string }>(
            "SELECT state FROM executor_commands WHERE child_id=? AND operation='stop' ORDER BY command_sequence",
            [child.child_id],
          )
          .map((row) => row.state),
      );
    const lease_adds_no_stop = async () => {
      const before = stops();
      await lease();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stops()).toEqual(before);
    };
    await lease_adds_no_stop();
    const fails = (command_id: string) =>
      mailbox.record_results(identity, {
        outcomes: [
          {
            command_id,
            child_outcome: {
              command_id,
              child,
              disposition: 'uncertain',
              result: { reason: 'The process did not end.' },
            } as WireValue<'CommandOutcome'>,
            model_list: null,
          },
        ],
      });
    const a_minute_later = () =>
      f.database.write((tx) =>
        tx.run(
          'UPDATE executor_commands SET finished_at_ms=finished_at_ms-60000 WHERE child_id=?',
          [child.child_id],
        ),
      );
    const unproven = () =>
      f.database
        .read((sql) =>
          new MailboxStallSource(ORIGINAL_MAC_MACHINE_ID).tracked_waits(sql, Date.now()),
        )
        .filter((wait) => wait.kind === 'machine_stop_unproven')
        .map(({ wait_key, started_at_ms }) => ({ wait_key, started_at_ms }));
    await fails(held_stops[1]!.command_id);
    await lease_adds_no_stop();
    a_minute_later();
    await lease();
    await vi.waitFor(() => expect(held_stops).toHaveLength(3));
    expect(held_stops[2]!.child).toEqual(child);

    // The User gets one alarm for this agent, not one for each repeat. It counts from the first
    // stop, and the tries keep one row.
    const [alarm] = unproven();
    expect(stops()).toHaveLength(1);
    await fails(held_stops[2]!.command_id);
    expect(unproven()).toEqual([alarm]);
    // A new try is not late to its machine because the first one is old.
    f.database.write((tx) => {
      const tried_at = alarm!.started_at_ms + 600_000;
      repeat_stop(tx, child, tried_at, ORIGINAL_MAC_MACHINE_ID);
      expect(tracked_waits(tx, tried_at, ORIGINAL_MAC_MACHINE_ID)).toEqual([
        expect.objectContaining({ kind: 'machine_command_unfetched', started_at_ms: tried_at }),
        expect.objectContaining({ kind: 'machine_stop_unproven', ...alarm }),
      ]);
      // The machine never saw this one. End it, so the next lease tries again.
      tx.run("UPDATE executor_commands SET state='finished',finished_at_ms=? WHERE child_id=?", [
        Date.now(),
        child.child_id,
      ]);
    });
    a_minute_later();
    await lease();
    await vi.waitFor(() => expect(held_stops).toHaveLength(4));
    expect(stops()).toHaveLength(1);
    expect(unproven()).toEqual([alarm]);

    // The proof of its stop still counts, also now. Then nothing is left to stop.
    expect(gone).not.toHaveBeenCalled();
    await prove_stop(held_stops[3]!);
    expect(unproven()).toEqual([]);
    await vi.waitFor(() => expect(assignment()!.closed_at_ms).not.toBeNull());
    expect(gone).toHaveBeenCalled();
    await lease_adds_no_stop();

    // Loading the first closed run must not decode another conversation's invalid counter.
    f.database.write((tx) => {
      expect(
        tx.run(
          "UPDATE machine_runs SET turn_number=9007199254740992 WHERE conversation_id=? AND stop_state='closed'",
          [next_conversation_id!],
        ).changes,
      ).toBe(1);
    });
    f.core.conversations.delete(first_conversation_id);
    expect(f.core.conversation_state(first_conversation_id)?.last_ended_turn_token).toEqual({
      conversation_id: first_conversation_id,
      turn_number: 1,
    });
  };
  // A Worker that never ran, or whose first message has no certain answer, starts again at once.
  const check_restart_without_a_worker = async () => {
    const restart = (id: string) =>
      restart_worker(f.core, f.database, OWNER, id, { now: () => 103 });
    const starts_again = async (id: string, old: string) => {
      expect((await mac.start(id)).started).toBe(true);
      const next = read(f.database, id).conversation_id!;
      expect(next).not.toBe(old);
      expect(await f.core.is_running(next)).toBe(true);
    };
    const refused = {
      disposition: 'refused',
      result: { error_type: 'BackendSpawnFailed', error_message: 'No such folder' },
    } as const;
    for (const answers of [
      { start: refused, write_prompt: refused },
      { write_prompt: { disposition: 'uncertain', result: { reason: 'no answer' } } },
    ] as const) {
      const { id } = mac.ticket();
      Object.assign(mac.answers, answers);
      await mac.start(id).catch(() => {});
      delete mac.answers.start;
      delete mac.answers.write_prompt;
      const old = read(f.database, id).conversation_id!;
      const before = held_stops.length;
      const restarting = restart(id);
      await vi.waitFor(() => expect(held_stops.length).toBeGreaterThan(before), 10_000);
      await prove_stop(held_stops.at(-1)!);
      await lease();
      await restarting;
      await starts_again(id, old);
    }

    // The process of the Mac ended after it took the start. The next one never heard of the Worker.
    mac.answers.recheck_cleanup = {
      disposition: 'uncertain',
      result: { complete: false, reason: 'Exact Worker cleanup source is unavailable' },
    };
    const lost = mac.ticket().id;
    await mac.crash_after_taking(() => mac.start(lost));
    const conversation = read(f.database, lost).conversation_id!;
    await vi.waitFor(() => expect(runs.owns_conversation(conversation)).toBe(false), 10_000);
    // An old check-in proves nothing, so the restart is refused and says what it waits for.
    mac.leave();
    f.database.write((tx) => tx.run('UPDATE machine_presence SET last_lease_at_ms=-1000000000'));
    await expect(restart(lost)).rejects.toThrow('Waiting for Mac: restart this Worker');
    expect(read(f.database, lost).conversation_id).toBe(conversation);
    await mac.come_back();
    await restart(lost);
    await starts_again(lost, conversation);

    // Here the next process finds the old agent. The restart waits until that agent is stopped.
    const found = mac.ticket().id;
    mac.leftovers.push({ ticket_id: found, conversation_id: '', reason: 'It still runs' });
    await mac.crash_after_taking(async () => {
      const starting = mac.start(found);
      await vi.waitFor(() => expect(read(f.database, found).conversation_id).toBeTruthy(), 10_000);
      mac.leftovers[0]!.conversation_id = read(f.database, found).conversation_id!;
      await starting;
    });
    const old = mac.leftovers[0]!.conversation_id;
    let answered = false;
    const waiting = restart(found).finally(() => (answered = true));
    await lease();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(answered).toBe(false);
    expect(read(f.database, found).conversation_id).toBe(old);
    mac.leftovers.length = 0;
    await lease();
    await waiting;
    await starts_again(found, old);
  };
  // Only teardown ends the poll loop. Report a Mac failure while the Worker waits for its reply.
  const check = async () => {
    await check_restart_without_a_worker();
    held_stops.length = 0;
    await check_restart();
  };
  await Promise.race([check(), mac.poll_loop]);
}, 30_000);

// Risk: a Worker that never started, or whose first message has no certain answer, has no process
// that can prove its stop. Its Ticket and its Manager must still go. The other delete tests stop a
// Worker that runs.
test('a delete removes a Ticket whose Worker has no process that can prove its stop', async () => {
  const mac = await home_with_a_mac();
  const { f, answers } = mac;
  const no_start = {
    disposition: 'refused',
    result: { error_type: 'BackendSpawnFailed', error_message: 'No such folder' },
  } as const;
  const states = [
    {
      recorded: 'backend_did_not_start',
      answers: { start: no_start, write_prompt: no_start },
    },
    {
      recorded: 'prompt_delivery_uncertain',
      answers: { write_prompt: { disposition: 'uncertain', result: { reason: 'no answer' } } },
    },
  ] as const;
  // The Mac knows no such process, so it can confirm nothing about it.
  const unknown = 'Exact Worker cleanup source is unavailable';
  answers.stop = { disposition: 'uncertain', result: { reason: unknown } };
  answers.recheck_cleanup = {
    disposition: 'succeeded',
    result: { complete: false, reason: unknown },
  };
  const target = { database: f.database, conversations: f.core, principal: OWNER };
  const check_deletes = async () => {
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
      ),
    );
    for (const machine of ['present', 'away']) {
      const manager_id = f.database.write((tx) =>
        create_manager(tx, {
          title: 'Garden',
          project_id: 'project_vylo',
          clock: new TestClock('2026-07-04T12:00:00.000Z'),
        }),
      ).id;
      const alone: string[] = [];
      const held: string[] = [];
      for (const state of states)
        for (const [ids, holder] of [
          [alone, undefined],
          [held, manager_id],
        ] as const) {
          const ticket = mac.ticket(holder);
          Object.assign(answers, state.answers);
          await mac.start(ticket.id).catch(() => {});
          delete answers.start;
          delete answers.write_prompt;
          const events = f.store.read_events_after(read(f.database, ticket.id).conversation_id!, 0);
          expect(JSON.stringify(events)).toContain(state.recorded);
          ids.push(ticket.id);
        }
      if (machine === 'away') mac.leave();
      // The deadline of a cleanup check on the Mac is 30 seconds. No delete waits for one.
      limits.wait = 0.2;
      const began = performance.now();
      for (const id of alone) await delete_ticket({ ...target, id }, null, () => 102);
      const deleted = await delete_manager(f.core, f.database, manager_id, f.database_path, {
        principal: OWNER,
        now: () => 102,
        tickets: { kind: 'delete' },
      });
      expect(performance.now() - began).toBeLessThan(10_000);
      expect(deleted.deleted_ticket_ids.sort()).toEqual([...held].sort());
      expect(f.database.read((sql) => sql.all('SELECT id FROM tickets'))).toEqual([]);
      expect(f.database.read((sql) => sql.all('SELECT id FROM managers'))).toEqual([
        { id: 'chief' },
      ]);
    }

    // The Mac is back with a new process, so no old agent runs. None is left open or starts again.
    const sent = () =>
      f.database.read((sql) => sql.all('SELECT command_id FROM executor_commands')).length;
    const sent_before = sent();
    mac.identity.executor_incarnation = '99999999-9999-4999-8999-999999999999';
    mac.identity.connection_generation = 2;
    await mac.come_back();
    const open = 'SELECT child_id FROM executor_child_assignments WHERE closed_at_ms IS NULL';
    await vi.waitFor(() => expect(f.database.read((sql) => sql.all(open))).toEqual([]), 5_000);
    const states_of_chats = [...f.core.conversations.values()];
    await vi.waitFor(() =>
      expect(states_of_chats.every((chat) => chat.retirement_task === null)).toBe(true),
    );
    expect(sent()).toBe(sent_before);
  };
  await Promise.race([check_deletes(), mac.poll_loop]);
});

// Gap: adjacent peers ignore unknown fields, so answer attachments must refuse before a pre-28 dispatch.
test('attachment answers refuse old or unknown executor identity before any native answer', async () => {
  const { database } = observe(fixture());
  const mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(database, mailbox, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    changes: new ChangeSignal(),
  });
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
    await expect(runs.save_answer(command)).rejects.toThrow('require attached conversations');
    // A decline is admitted in the transaction that inserts it, against the stored lease. An
    // executor that is replaced, or that does not advertise declines, takes no command.
    const ask = {
      child: answer.child,
      turn: answer.turn!,
      ask_id: 'q',
      kind: 'user_input' as const,
    };
    const decline = (command_id: string): WireValue<'ChildCommand'> => ({
      ...answer,
      command_id,
      operation: 'answer_user_input',
      arguments: {
        kind: 'answer_user_input',
        request_id: 'q',
        answers: [],
        user_input_action: 'decline',
        answer: {
          answer_id: command_id,
          ask,
          option_id: null,
          user_input_action: 'decline',
          user_input_answers: [],
          accepted_at_vps_ms: 1,
        },
      },
    });
    const lease = (executor_incarnation: string, supports_user_input_decline?: boolean) => {
      const request = machine_lease_request();
      database.write((tx) =>
        accept_lease_in_transaction(
          tx,
          {
            ...request,
            identity: { ...request.identity, executor_incarnation, supports_user_input_decline },
          },
          1,
          ORIGINAL_MAC_MACHINE_ID,
        ),
      );
    };
    lease(answer.child.executor_incarnation);
    database.write((tx) =>
      tx.run(
        "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,?,?,'ticket','ticket',0)",
        [answer.child.executor_incarnation, answer.child.child_id, answer.child.conversation_id],
      ),
    );
    const put = async (command_id: string) => {
      const placed = await mailbox.put_child_command(decline(command_id));
      return 'result' in placed ? placed.result.reason : 'inserted';
    };
    expect(await put('unsupported')).toBe('question_decline_unsupported');
    expect(mailbox.command_row('unsupported')).toBeNull();
    lease(answer.child.executor_incarnation, true);
    expect(await put('supported')).toBe('inserted');
    lease('22222222-2222-4222-8222-222222222222', true);
    expect(await put('replaced')).toBe('executor_process_replaced');
    // The action tag is admitted on a question only, with its whole durable answer.
    const args = decline('tag').arguments as WireValue<'AnswerUserInput'>;
    const refused: WireValue<'ChildCommand'>[] = [
      { ...decline('tag'), arguments: { ...args, kind: 'answer_user_input', answer: null } },
      {
        ...decline('tag'),
        arguments: {
          ...args,
          kind: 'answer_user_input',
          answer: { ...args.answer!, user_input_answers: null },
        },
      },
      {
        ...answer,
        command_id: 'tag',
        arguments: {
          kind: 'answer_permission_ask',
          ask_id: 'ask',
          option_id: 'allow',
          answer: {
            ...args.answer!,
            ask: { ...ask, ask_id: 'ask', kind: 'permission' },
            option_id: 'allow',
            user_input_answers: null,
          },
        },
      },
    ];
    for (const command of refused)
      expect(() => decode_value(command, 'ChildCommand')).toThrow(ExecutorValidationError);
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
      "INSERT INTO message_commands SELECT ?,message_order,attempt_id FROM messages WHERE conversation_id||':'||message_id=?",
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
        .catch(() => {});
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
        sql.get<{ state: string }>(
          "SELECT state FROM messages WHERE conversation_id||':'||message_id=?",
          ['core:sender'],
        ),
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
        child: target.child,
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
          mode: 'queue',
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

// Risk: a message that Send now passed is lost or sent twice after a restart, or the send in one
// conversation drops a waiting message in another. The test above sends its queue in order.
test('Send now on a later message leaves the earlier one queued across two home restarts', async () => {
  const { resume_recipient_deliveries } = await import('../message_delivery/recovery.ts');
  const { text_message_content } = await import('../conversation/message_content.ts');
  const { TurnEnded } = await import('../conversation/backends/contracts.ts');
  const { ConversationStartRequest } = await import('../conversation/contracts.ts');
  const f = await queue_behind_first_prompt();
  const accept_next = async (count: number) => {
    await vi.waitFor(() => expect(f.prompts).toHaveLength(count));
    const prompt = f.prompts[count - 1];
    await vi.waitFor(() => expect(f.mailbox.has_waiter(prompt.command_id)).toBe(true));
    await f.accept(prompt);
    return prompt;
  };
  await f.core.start_conversation(
    new ConversationStartRequest({
      account_id: null,
      conversation_id: 'other',
      model: 'model',
      workspace_folder: '/workspace',
    }),
  );
  const to_other = (id: string) =>
    f.core.send('other', text_message_content(`for the other: ${id}`), {
      mode: 'queue',
      sender_label: 'Owner',
      sender_message_id: id,
    });
  const starting = to_other('other-first');
  await accept_next(2);
  await starting;
  await to_other('other-queued');

  const [, second] = await f.core.held_prompts('core');
  const sending = f.core.promote_held_prompt('core', second.held_prompt_id, 'send_now', {
    reason: 'held_prompt_promotion',
  });
  await vi.waitFor(() => expect(f.cancels).toHaveLength(1));
  const [cancel] = f.cancels;
  await f.mailbox.publish_settlements([
    [
      {
        command_id: cancel.command_id,
        command_sequence: 9,
        created_at_vps_ms: 9,
        child_command: cancel,
      },
      {
        command_id: cancel.command_id,
        child_outcome: {
          command_id: cancel.command_id,
          child: f.reference,
          disposition: 'succeeded',
          result: {},
        },
        model_list: null,
      },
    ],
  ]);
  const { turn } = await accept_next(3);
  expect((await sending)!.constructor.name).toBe('PromptDeliveryStarted');

  const waiting = async (home: ReturnType<typeof setup>, id: string) =>
    (await home.core.held_prompts(id)).map((row) => row.sender_message_id);
  const reopen = () => f.restore(false, { turn: turn!, incarnation_current: true });
  const first = reopen();
  resume_recipient_deliveries(first.core);
  await first.core.wait_until_quiescent();
  await first.core.shutdown({ deadline: performance.now() / 1000 + 2 });
  const restarted = reopen();
  try {
    resume_recipient_deliveries(restarted.core);
    await restarted.core.wait_until_quiescent();
    expect(await waiting(restarted, 'core')).toEqual(['first-queued']);
    expect(await waiting(restarted, 'other')).toEqual(['other-queued']);
    expect(f.prompts).toHaveLength(3);

    await restarted.core.take_backend_event(turn!, new TurnEnded({ ending: 'completed' }));
    await accept_next(4);
    expect(await waiting(restarted, 'other')).toEqual(['other-queued']);
    await restarted.core.take_backend_event(
      { conversation_id: 'other', turn_number: 1 },
      new TurnEnded({ ending: 'completed' }),
    );
    await accept_next(5);
    await restarted.core.wait_until_quiescent();
    const delivered = (id: string) =>
      restarted.store
        .read_events_after(id, 0)
        .flatMap(({ payload }) => (payload.kind === 'prompt' ? [payload.sender_message_id] : []));
    expect(delivered('core')).toEqual(['sender', 'second-queued', 'first-queued']);
    expect(delivered('other')).toEqual(['other-first', 'other-queued']);
    expect(
      f.prompts.slice(2).map((prompt) => (prompt.arguments as never)['sender_content']),
    ).toMatchObject([
      [{ text: 'then write the notes' }],
      [{ text: 'check the build' }],
      [{ text: 'for the other: other-queued' }],
    ]);
    expect(await waiting(restarted, 'core')).toEqual([]);
    expect(await waiting(restarted, 'other')).toEqual([]);
    expect(f.prompts).toHaveLength(5);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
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
      "INSERT INTO message_commands SELECT ?,message_order,attempt_id FROM messages WHERE conversation_id||':'||message_id=?",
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
  const two_seconds = () => ({ deadline: performance.now() / 1000 + 2 });
  const notices = (home: typeof first) =>
    home.store
      .read_events_after('core', 0)
      .flatMap(({ payload }) => (payload.kind === 'system_notice' ? [payload.notice_text] : []));
  const first = f.restore(false);
  resume_recipient_deliveries(first.core);
  await vi.waitFor(() => expect(notices(first)).toHaveLength(1));
  await first.core.send('core', text_message_content('one more'), {
    mode: 'queue',
    sender_label: 'Owner',
    sender_message_id: 'third-queued',
  });
  await first.core.interrupt('core', { reason: 'explicit_interrupt' });
  await first.core.wait_until_quiescent();
  await first.core.shutdown(two_seconds());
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
  await second.core.shutdown(two_seconds());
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
    await third.core.shutdown(two_seconds());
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
        // The recorded refusal tells clients, by type, that no retry and no other model can help.
        expect(f.store.sender_message_outcome('core', 'direct')!.payload).toMatchObject({
          kind: 'prompt_delivery_refused',
          saved_session_missing: true,
        });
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
      // The start that found no session used the start of this second, so this one is the next.
      await vi.waitFor(() => expect(f.prompts).toHaveLength(3), 3_000);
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
  const { decode_message } = await import('../message_delivery/data/messages.ts');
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
      "INSERT INTO message_commands SELECT ?,message_order,attempt_id FROM messages WHERE conversation_id||':'||message_id=?",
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
        "SELECT payload FROM messages WHERE conversation_id||':'||message_id=?",
        ['core:sender'],
      ),
    )!.payload;
    restarted.store.append_events('core', [
      refused_row(
        f.database.read((sql) => decode_message(sql, 'core', payload)),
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
      link_message_command(tx, command.command_id, 'steer');
    });
    return 'no_answer' as const;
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

// The Ticket risk on a remote Ticket: the executor must carry the attachment refusal across the
// relay and across a home restart, map it to its own reason, and leak no backend text. An older
// home, which ignores the discriminator, must still refuse to write rather than treat it as a spawn.
test('an unsupported attachment refusal keeps its reason across the executor and a restart', async () => {
  // The executor serializes the real error under the shared write-refusal tag with a narrow
  // discriminator, so an older home refuses to write plainly and a newer home reads the attachment
  // reason. The synthetic error names a file to prove no recorded row ever carries it.
  const refused_image = new MessageImage({ stored_file_id: 'image-1', media_type: 'image/png' });
  const content = [new MessageText({ text: 'look at this' }), refused_image];
  const f = await remote_fixture('normal', content);
  try {
    const {
      MAC_FOLDER_REFUSED_REASON,
      OUTPUT_LINE_LIMIT_REASON,
      RESUME_OPTION_UNSUPPORTED_REASON,
    } = await import('../conversation/backends/safe_failures.ts');
    const { failure_reason } = await import('./machine/runner/logic/failure_reason.ts');
    const { BackendSpawnFailed, PromptWriteFailed } =
      await import('../conversation/backends/contracts.ts');

    // Safe failure classification recognizes only the exact fixed reasons and blocks arbitrary markers.
    expect(failure_reason(new BackendSpawnFailed(OUTPUT_LINE_LIMIT_REASON))).toBe(
      OUTPUT_LINE_LIMIT_REASON,
    );
    expect(failure_reason(new BackendSpawnFailed(RESUME_OPTION_UNSUPPORTED_REASON))).toBe(
      RESUME_OPTION_UNSUPPORTED_REASON,
    );
    // macOS refused the working folder, and the Mac has the new name.
    const { open_working_folder, refused_folders } = await import('./machine/protected_folders.ts');
    const refuse = async () => Promise.reject(Object.assign(new Error(), { code: 'EPERM' }));
    const home = mkdtempSync(join(tmpdir(), 'mac-folders-'));
    mkdirSync(join(home, 'Documents/garden'), { recursive: true });
    mkdirSync(join(home, 'launcher-receipts'));
    const open = (path: string) => open_working_folder(join(home, path), home, 'darwin', refuse);
    await open('garden');
    await expect(open('Documents/garden')).rejects.toThrow(MAC_FOLDER_REFUSED_REASON);
    expect(failure_reason(new BackendSpawnFailed(MAC_FOLDER_REFUSED_REASON))).toBe(
      MAC_FOLDER_REFUSED_REASON,
    );
    expect(await refused_folders(home)).toEqual([]);
    writeFileSync(
      join(home, 'launcher-receipts/one.json'),
      JSON.stringify({ ready: true, signing_requirement_changed: true }),
    );
    expect(await refused_folders(home)).toEqual([{ name: 'Documents', allowed: true }]);
    rmSync(home, { recursive: true });
    expect(failure_reason(new BackendSpawnFailed('SENSITIVE_MARKER_999 failed'))).toBe(
      'Cause unknown',
    );
    expect(
      failure_reason(new BackendSpawnFailed(`${OUTPUT_LINE_LIMIT_REASON} SENSITIVE_MARKER_999`)),
    ).toBe('Cause unknown');

    const produced = error_outcome(
      f.command,
      new PromptAttachmentUnsupported('would ignore secret.pdf'),
    );
    expect(produced.result.error_type).toBe('PromptWriteRefused');
    expect(produced.result.refusal_subtype).toBe('attachment_not_supported');
    // The home reconstructs the subtype and the delivery maps it to the attachment reason.
    const fate = await f.finish(produced);
    expect(fate).toBeInstanceOf(PromptDeliveryRefused);
    expect((fate as PromptDeliveryRefused).refusal_reason).toBe('attachment_not_supported');
    const rows = f.store.read_events_after('core', 0);
    for (const row of rows) expect(JSON.stringify(row)).not.toContain('secret.pdf');
    for (const row of rows.filter((entry) => entry.kind === 'prompt_delivery_refused'))
      expect((row.payload as { refusal_detail: string | null }).refusal_detail ?? null).toBeNull();
  } finally {
    await f.close();
  }

  // After a home restart the retained write_prompt is still pending. Its late native outcome must
  // resume through recovery, record the attachment reason once with no detail, and never resend.
  const save_waiting_command = (h: Awaited<ReturnType<typeof remote_fixture>>) => {
    const envelope = {
      command_id: h.command.command_id,
      command_sequence: 1,
      created_at_vps_ms: 1,
      child_command: h.command,
    };
    h.database.write((tx) => {
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id) VALUES(?,?,?,?,?,?,?,'waiting',1,?)",
        [
          h.command.command_id,
          h.reference.executor_incarnation,
          'write_prompt',
          'core',
          h.reference.child_id,
          h.command.turn!.turn_number,
          JSON.stringify(envelope),
          ORIGINAL_MAC_MACHINE_ID,
        ],
      );
      tx.run(
        "INSERT INTO message_commands SELECT ?,message_order,attempt_id FROM messages WHERE conversation_id||':'||message_id=?",
        [h.command.command_id, 'core:sender'],
      );
    });
  };
  const g = await remote_fixture('after_stop', content);
  save_waiting_command(g);
  void g.sending.catch(() => {});
  g.offline();
  const restarted = g.restore();
  try {
    await g.proxy.detach();
    await g.sending.catch(() => {});
    // No pre-inserted refusal: the late native outcome itself drives the recovered refusal.
    await g
      .finish(error_outcome(g.command, new PromptAttachmentUnsupported('would ignore secret.pdf')))
      .catch(() => {});
    await vi.waitFor(() =>
      expect(restarted.core.conversations.get('core')!.reserved_turn).toBeNull(),
    );
    const rows = restarted.store.read_events_after('core', 0);
    const receipts = rows.filter(
      (event) =>
        'sender_message_id' in event.payload && event.payload.sender_message_id === 'sender',
    );
    // One recipient receipt with the attachment reason and no detail, a refused lifecycle summary,
    // no leaked synthetic text, and no second prompt on the wire.
    expect(receipts).toHaveLength(1);
    expect(receipts[0].kind).toBe('prompt_delivery_refused');
    expect((receipts[0].payload as { refusal_reason: string }).refusal_reason).toBe(
      'attachment_not_supported',
    );
    // The refused message keeps its image, so Edit can bring it back.
    expect((receipts[0].payload as { content: MessageContent }).content).toMatchObject(content);
    expect(
      (receipts[0].payload as { refusal_detail: string | null }).refusal_detail ?? null,
    ).toBeNull();
    for (const row of rows) expect(JSON.stringify(row)).not.toContain('secret.pdf');
    expect(
      restarted.store.lifecycle_facts('core').find((fact) => fact.operation === 'prompt')?.status,
    ).toBe('refused');
    expect(g.prompts).toHaveLength(1);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 2 });
    await g.close();
  }

  // The same restart with a fixed cause, by the late native outcome and by the saved one. An unsent
  // prompt stops the step, but a child that only asks to be replaced does not. Any other text of
  // the agent stays in the chat, because the Ticket does not show it.
  const { NeedsRebind, PromptWriteRefused } = await import('../conversation/backends/contracts.ts');
  const { reconcile_recipient_message } = await import('../message_delivery/recovery.ts');
  const { OUTPUT_LINE_LIMIT_REASON } = await import('../conversation/backends/safe_failures.ts');
  for (const saved of [false, true])
    for (const [ErrorType, refusal_reason, text] of [
      [PromptWriteRefused, 'backend_did_not_start', OUTPUT_LINE_LIMIT_REASON],
      [NeedsRebind, 'write_to_backend_failed', OUTPUT_LINE_LIMIT_REASON],
      ...(saved
        ? []
        : ([[PromptWriteRefused, 'write_to_backend_failed', 'The folder is gone']] as const)),
    ] as const) {
      const h = await remote_fixture('after_stop');
      const late = error_outcome(h.command, new ErrorType(text));
      save_waiting_command(h);
      void h.sending.catch(() => {});
      h.offline();
      if (saved)
        h.database.write((tx) =>
          tx.run("UPDATE executor_commands SET state='finished',finished_at_ms=2,outcome_json=?", [
            JSON.stringify({ child_outcome: late }),
          ]),
        );
      const again = h.restore();
      try {
        await h.proxy.detach();
        await h.sending.catch(() => {});
        if (saved) await reconcile_recipient_message(again.core, 'core', 'sender');
        else await h.finish(late).catch(() => {});
        await vi.waitFor(() =>
          expect(again.store.sender_message_outcome('core', 'sender')?.payload).toMatchObject({
            kind: 'prompt_delivery_refused',
            refusal_reason,
            refusal_detail: text,
          }),
        );
        expect(h.prompts).toHaveLength(1);
      } finally {
        await again.core.shutdown({ deadline: performance.now() / 1000 + 2 });
        await h.close();
      }
    }

  // Uncertain remote outcome with recognized overflow keeps command ID on RemoteCommandUncertain,
  // stores the fixed reason alone in failure_detail, and never resends. Negative control with a
  // sensitive marker never leaks into failure_detail.
  const { PromptWriteFailed } = await import('../conversation/backends/contracts.ts');
  const u_safe = await remote_fixture();
  try {
    const outcome = error_outcome(u_safe.command, new PromptWriteFailed(OUTPUT_LINE_LIMIT_REASON));
    expect(outcome.disposition).toBe('uncertain');
    const fate = await u_safe.finish(outcome);
    expect(fate.constructor.name).toBe('PromptDeliveryUncertain');
    const uncertain_row = u_safe.store
      .read_events_after('core', 0)
      .find((event) => event.kind === 'prompt_delivery_uncertain');
    expect((uncertain_row?.payload as { failure_detail: string | null }).failure_detail).toBe(
      OUTPUT_LINE_LIMIT_REASON,
    );
    expect(u_safe.prompts).toHaveLength(1);
  } finally {
    await u_safe.close();
  }

  const u_sensitive = await remote_fixture();
  try {
    const outcome = error_outcome(
      u_sensitive.command,
      new PromptWriteFailed('provider fault SENSITIVE_MARKER_XYZ'),
    );
    expect(outcome.disposition).toBe('uncertain');
    const fate = await u_sensitive.finish(outcome);
    expect(fate.constructor.name).toBe('PromptDeliveryUncertain');
    const rows = u_sensitive.store.read_events_after('core', 0);
    for (const row of rows) expect(JSON.stringify(row)).not.toContain('SENSITIVE_MARKER_XYZ');
    const uncertain_row = rows.find((event) => event.kind === 'prompt_delivery_uncertain');
    expect((uncertain_row?.payload as { failure_detail: string | null }).failure_detail).toBe(
      u_sensitive.command.command_id,
    );
    expect(u_sensitive.prompts).toHaveLength(1);
  } finally {
    await u_sensitive.close();
  }
});

test('an interrupt returns each steer that the agent did not read, one time and in order', async () => {
  const { text_message_content, message_content_text } =
    await import('../conversation/message_content.ts');
  const { AgentMessageCompleted, ToolCallFinished, ToolCallStarted, TurnEnded } =
    await import('../conversation/backends/contracts.ts');
  const { read_page } = await import('../conversation/views/data/storage.ts');
  const f = await remote_fixture();
  const accepted = (command: WireValue<'ChildCommand'>): WireValue<'CommandOutcome'> => ({
    command_id: command.command_id,
    child: f.reference,
    disposition: 'succeeded',
    result: {
      kind: command.operation === 'steer' ? 'steer_accepted' : 'prompt_accepted',
      composed_content_delivered: true,
      agent_acceptance_proven: true,
    },
  });
  const steers = new Map<string, string>();
  f.on_steer(async (command) => {
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,machine_id) VALUES(?,?,'steer','core',?,?,?,'finished',2,?)",
        [
          command.command_id,
          f.reference.executor_incarnation,
          f.reference.child_id,
          command.turn!.turn_number,
          JSON.stringify(command),
          ORIGINAL_MAC_MACHINE_ID,
        ],
      );
      link_message_command(tx, command.command_id, 'steer');
    });
    steers.set(message_content_text((command.arguments as never)['content']), command.command_id);
    return accepted(command);
  });
  const send = (text: string, mode: 'steer' | 'queue' | 'send_now', id = text) =>
    f.core.send('core', text_message_content(text), {
      sender_label: 'Owner',
      sender_message_id: id,
      mode,
    });
  let ticket = create(f.database);
  f.database.write((tx) =>
    tx.run("UPDATE tickets SET conversation_id='core' WHERE id=?", [ticket.id]),
  );
  /** The mover starts the next step while the turn runs, so its message joins as a steer. */
  const steer_opener = async (text: string, decided = false) => {
    ticket = start_step(f.database, ticket.id)!;
    const { opener_message_id } = f.database.read((sql) =>
      sql.get<{ opener_message_id: string }>(
        'SELECT opener_message_id FROM ticket_step_attempts WHERE attempt_id=?',
        [ticket.step_attempt!.attempt_id],
      ),
    )!;
    f.database.write((tx) =>
      tx.run(
        "UPDATE ticket_step_attempts SET opener_dispatch='dispatch_started',decision_notes=COALESCE(?,decision_notes) WHERE attempt_id=?",
        [
          decided ? null : JSON.stringify([{ operation_id: text, text }]),
          ticket.step_attempt!.attempt_id,
        ],
      ),
    );
    await send(text, 'steer', opener_message_id);
    return opener_message_id;
  };
  /** The next step carries each note that is not marked received. */
  const note_received = () =>
    f.database.read((sql) =>
      sql.get<{ received: number | null }>(
        "SELECT json_extract(decision_notes,'$[0].received') AS received FROM ticket_step_attempts WHERE attempt_id=?",
        [ticket.step_attempt!.attempt_id],
      ),
    )!.received === 1;
  const step_goes_on = () =>
    expect(read(f.database, ticket.id).step_attempt).toMatchObject({
      attempt_id: ticket.step_attempt!.attempt_id,
      state: 'active',
    });
  const answer_cancel = async (result: Record<string, unknown>, cancel = f.cancels.at(-1)!) => {
    const outcome = {
      command_id: cancel.command_id,
      child: f.reference,
      disposition: 'succeeded' as const,
      result: result as never,
    };
    await f.mailbox.publish_settlements([
      [
        {
          command_id: cancel.command_id,
          command_sequence: 9,
          created_at_vps_ms: 9,
          child_command: cancel,
        },
        { command_id: cancel.command_id, child_outcome: outcome, model_list: null },
      ],
    ]);
  };
  const prompt_texts = () =>
    f.prompts.slice(1).map((prompt) => JSON.stringify((prompt.arguments as never)['content']));
  const waiting = async () =>
    (await f.core.held_prompts('core')).map((held) => held.sender_message_id);
  const rows = () =>
    f.database.read((sql) =>
      read_page(sql, 'core', 'full').items.flatMap((item) =>
        item.kind === 'row' && ['prompt', 'prompt_uncertain'].includes(item.row_kind)
          ? [`${item.row_kind}:${/"text":"([^"]*)"/.exec(JSON.stringify(item))?.[1]}`]
          : [],
      ),
    );
  const start_next = async (count: number) => {
    // An automatic start on a busy machine tries again after 1, 2 and 4 seconds.
    await vi.waitFor(() => expect(f.prompts).toHaveLength(count), { timeout: 10_000 });
    await vi.waitFor(() => expect(f.mailbox.has_waiter(f.prompts.at(-1)!.command_id)).toBe(true));
    await f.finish(accepted(f.prompts.at(-1)!), f.prompts.at(-1)!);
    await vi.waitFor(() => expect(f.state.phase).toBe('running'));
  };
  try {
    await f.finish(accepted(f.command));
    // Stop. The answer names one of two steers. A message queued later must not pass it.
    await steer_opener('unread, with note one');
    await send('read', 'steer');
    await send('later', 'queue');
    const stopping = f.core.interrupt('core');
    await vi.waitFor(() => expect(f.cancels).toHaveLength(1));
    const stop = f.cancels.at(-1)!;
    await answer_cancel({ unread_steers: [steers.get('unread, with note one')] });
    await start_next(2);
    await stopping;
    expect(prompt_texts()[0]).toMatch(/note one[\s\S]*later/);
    step_goes_on();
    // The same answer a second time changes nothing.
    await answer_cancel({ unread_steers: [steers.get('unread, with note one')] }, stop);

    // Send now goes first. The returned steer waits, and the chat does not show it as delivered.
    ticket = accept(
      f.database,
      propose(f.database, read(f.database, ticket.id), 'Plan.'),
      'what_changes',
    );
    const returned = await steer_opener('returned, with note two');
    expect(note_received()).toBe(false);
    const sending = send('urgent', 'send_now');
    await vi.waitFor(() => expect(f.cancels).toHaveLength(2));
    await answer_cancel({ unread_steers: [steers.get('returned, with note two')] });
    await start_next(3);
    await sending;
    expect(prompt_texts()[1]).toContain('urgent');
    await vi.waitFor(async () => expect(await waiting()).toEqual([returned]));
    expect(note_received()).toBe(false);
    expect(rows().filter((row) => row.endsWith('note two'))).toEqual([]);
    await f.core.take_backend_event(
      f.state.running_turn!.token,
      new TurnEnded({ ending: 'completed' }),
    );
    await start_next(4);
    expect(prompt_texts()[2]).toContain('note two');
    expect(note_received()).toBe(true);
    expect(rows().filter((row) => row.endsWith('note two'))).toEqual([
      'prompt:returned, with note two',
    ]);
    step_goes_on();
    ticket = accept(
      f.database,
      propose(f.database, read(f.database, ticket.id), 'Built.'),
      'implementation',
    );
    expect(
      f.database
        .read((sql) => decision_notes(sql, ticket.step_attempt!.attempt_id))
        .map((note) => note.text),
    ).toEqual([expect.stringMatching(/^User approved the Implementation proposal #\d+\.$/)]);

    // No list. A message after the end of a tool call proves that the agent read the steer. Words
    // before that end and a call after it do not.
    const agent_does = async (...events: BackendEventValue[]) => {
      for (const event of events)
        await f.core.take_backend_event(f.state.running_turn!.token, event);
    };
    const said = () => new AgentMessageCompleted({ content: text_message_content('done') });
    const started = (tool_call_id: string) =>
      new ToolCallStarted({ tool_call_id, title: 'Read', tool_kind: 'read' });
    const finished = (tool_call_id: string) =>
      new ToolCallFinished({ tool_call_id, tool_call_status: 'completed' });
    await agent_does(started('first'));
    await send('answered', 'steer');
    await agent_does(finished('first'), said());
    await send('doubtful', 'steer');
    await agent_does(said(), started('second'), finished('second'), started('third'));
    await f.core.interrupt('core');
    await answer_cancel({});
    await vi.waitFor(() => expect(rows()).toContain('prompt_uncertain:doubtful'));
    expect(rows()).toContain('prompt:answered');
    expect(await waiting()).toEqual([]);
    expect(f.prompts).toHaveLength(4);

    // The same Stop leaves a decision's note without a message. The step brings it again.
    const file = (body: string, read_note?: number | null) => {
      try {
        f.database.write((tx) =>
          apply(tx, 'propose', ticket.id, {
            body,
            principal: { kind: 'ticket', id: ticket.id },
            now: 100,
            read_note,
          }),
        );
        return 'filed';
      } catch (error) {
        return (error as Error).message;
      }
    };
    const complete_turn = () =>
      f.core.take_backend_event(
        f.state.running_turn!.token,
        new TurnEnded({ ending: 'completed' }),
      );
    const { AttachmentUploadService } =
      await import('../conversation/attachment_uploads/service.ts');
    const uploads = new AttachmentUploadService(f.database, fixture_path(f.database), {
      now: () => 100,
      disk_free_bytes: () => 20 * 1024 ** 3,
    });
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const { upload_id } = uploads.reserve(OWNER, {
      destination: { kind: 'ticket', id: ticket.id, expected_conversation_id: 'core' },
      filename: 'a.png',
      byte_count: bytes.length,
    });
    await uploads.transfer(
      upload_id,
      (async function* () {
        yield bytes;
      })(),
    );
    const png = { piece: 'attachment_upload', upload_id };
    let turns = 4;
    for (const attachments of [[], [png]]) {
      void send(`work ${turns}`, 'queue');
      await start_next(++turns);
      expect(file('Landed.', null)).toBe('filed');
      const { proposal_id, pending_proposal } = read(f.database, ticket.id);
      const { field } = pending_proposal!;
      const command = { decision: 'send_back', field, proposal_id, attachments };
      f.database.write((tx) =>
        apply(
          tx,
          'decide',
          ticket.id,
          `d${turns}`,
          { ...command, message: 'Redo.' },
          OWNER,
          100,
          uploads,
        ),
      );
      await copy_sent_back_files(
        f.database,
        uploads.db_path,
        uploads,
        ticket.id,
        () => 100,
        async (save) => save(),
      );
      await steer_opener(`redo ${turns}`, true);
      const cancels = f.cancels.length;
      await f.core.interrupt('core');
      await vi.waitFor(() => expect(f.cancels).toHaveLength(cancels + 1));
      await answer_cancel({});
      await vi.waitFor(() => expect(rows()).toContain(`prompt_uncertain:redo ${turns}`));
      const stopped = ticket.step_attempt!.attempt_id;
      void send(`go on ${turns}`, 'queue');
      await start_next(++turns);
      const refusal = file('Again.', attachments.length ? Number(proposal_id) : undefined);
      expect(refusal).toMatch(
        /^Not filed[^]*Redo\.[^]*nd your turn\. The message[^]* starts the next one\.$/,
      );
      await complete_turn();
      const again = read(f.database, ticket.id).step_attempt!;
      expect(again).toMatchObject({ state: 'queued' });
      expect(again.attempt_id).not.toBe(stopped);
      const brought = steer_opener(`redo again ${turns}`, true);
      await start_next(++turns);
      await brought;
      expect(note_received()).toBe(true);
      expect(file('Again.')).toBe('filed');
      f.database.write((tx) =>
        apply(
          tx,
          'decide',
          ticket.id,
          `clear${turns}`,
          {
            ...command,
            field: read(f.database, ticket.id).pending_proposal!.field,
            proposal_id: read(f.database, ticket.id).proposal_id,
            attachments: [],
            message: null,
          },
          OWNER,
          100,
        ),
      );
      await complete_turn();
    }

    // The machine goes away, so nobody can ask. The resumed step carries the note again.
    void send('go on', 'queue');
    await start_next(++turns);
    await agent_does(started('fourth'));
    await send('proved', 'steer');
    await agent_does(finished('fourth'), said());
    await steer_opener('cut off, with note three');
    expect(note_received()).toBe(false);
    await send('maybe read', 'steer');
    const { stored_file_id } = await f.core.options.message_files.keep(
      'core',
      Buffer.from('image'),
      { media_type: 'image/png' },
    );
    const image = { piece: 'image', media_type: 'image/png', stored_file_id };
    const gone = { ...image, stored_file_id: 'f_gone', file_name: 'gone.png' };
    f.database.write((tx) =>
      tx.run(
        "UPDATE messages SET payload=json_set(payload,'$.content',json(?)) WHERE message_id='maybe read'",
        [
          JSON.stringify([
            { piece: 'text', text: `maybe read${'\u0001'.repeat(100_000)}` },
            image,
            gone,
          ]),
        ],
      ),
    );
    /** As a new machine program ends the turn: the interruption first, and then the turn. */
    const cut = async (ending: () => Promise<unknown>) => {
      f.database.write((tx) => {
        const open_turns = read_unresolved_turns(tx, { conversation_ids: ['core'] });
        const id = `mac-process:${open_turns[0]!.turn_number}`;
        import_captured_turns(
          tx,
          {
            version: 1,
            deployment_id: id,
            capture_id: id,
            captured_at: 1,
            state: 'captured',
            detail: null,
            turns: open_turns,
          },
          { ended_by: 'A machine restart' },
        );
      });
      f.core.start_admission.retire_remote(f.database, f.reference);
      await ending();
      set_phase(f.state, 'idle');
      await recover_conversations(f.core, f.database, { conversation_ids: ['core'] });
    };
    const end = () => f.core.end_turn(f.state, f.state.running_turn!, 'interrupted', null);
    await cut(end);
    const resumed = read(f.database, ticket.id).step_attempt!;
    expect(resumed.attempt_id).not.toBe(ticket.step_attempt!.attempt_id);
    expect(f.database.read((sql) => decision_notes(sql, resumed.attempt_id))).toEqual([
      { operation_id: 'cut off, with note three', text: 'cut off, with note three' },
    ]);
    expect(
      prompt_texts()
        .join()
        .match(/unread, with note one/g),
    ).toHaveLength(1);

    // The notice in front of the resumed step quotes what the agent possibly did not read. The
    // step carries its own note. A second cut hides whether this notice arrived.
    expect(f.prompts).toHaveLength(turns);
    const resumed_step = 'the resumed step, with note three';
    void steer_opener(resumed_step).catch(() => {});
    await vi.waitFor(() => expect(f.prompts).toHaveLength(turns + 1));
    const content = () => (f.prompts.at(-1)!.arguments as never)['content'] as unknown[];
    expect(content()).toMatchObject([
      {
        text: expect.stringMatching(
          /\n1 message came just before the cut[\s\S]*From Owner, at .* UTC:\nmaybe read\u0001+$/,
        ),
      },
      { stored_file_id },
      {
        text: expect.stringMatching(
          /"gone\.png"[\s\S]*missing now[\s\S]*too long[\s\S]*End of the messages from before the cut\.\n\nthe resumed step, with note three$/,
        ),
      },
    ]);
    expect(
      prompt_texts()
        .at(-1)!
        .match(/note three/g),
    ).toHaveLength(1);
    expect(prompt_texts().at(-1)).not.toContain('proved');
    expect(prompt_texts().at(-1)!.length).toBeLessThan(MAX_ENVELOPE_BYTES / 2);
    const lost = f.prompts.at(-1)!;
    await cut(async () => {
      await f.finish(
        {
          command_id: lost.command_id,
          child: f.reference,
          disposition: 'uncertain',
          result: { error_type: 'PromptWriteFailed', error_message: 'reply lost' },
        },
        lost,
      );
      await vi.waitFor(() => expect(rows()).toContain(`prompt_uncertain:${resumed_step}`));
      // The proof that the old machine program stopped frees the conversation.
      f.state.reserved_turn?.resolved.resolve();
      f.state.reserved_turn = null;
      f.state.child_is_quarantined = false;
      f.database.write((tx) =>
        tx.run(
          "INSERT INTO message_commands SELECT ?,message_order,attempt_id FROM messages WHERE json_extract(payload,'$.text')=? OR message_id='maybe read'",
          [lost.command_id, resumed_step],
        ),
      );
    });
    expect(f.prompts).toHaveLength(turns + 1);
    void send('next', 'queue');
    await start_next(turns + 2);
    // The message was in both turns. The next step carries the note, so the notice does not.
    expect(prompt_texts().at(-1)).toMatch(/gone\.png[\s\S]*End of the messages[\s\S]*next/);
    expect(
      prompt_texts()
        .at(-1)!
        .match(/maybe read/g),
    ).toHaveLength(1);
    expect(prompt_texts().at(-1)).not.toMatch(/resumed step|note three/);
    f.database.write((tx) =>
      apply(tx, 'worker_restarted', ticket.id, { killed_conversation_id: null, now: 100 }),
    );
    const next_step = read(f.database, ticket.id).step_attempt!;
    expect(f.database.read((sql) => decision_notes(sql, next_step.attempt_id))).toMatchObject([
      { text: resumed_step },
    ]);

    // No step resumes a Ticket that waits for a review. Only a possibly unread message starts it.
    propose(f.database, read(f.database, ticket.id), 'Done.');
    await cut(end);
    expect(f.prompts).toHaveLength(turns + 2);
    void send('hello', 'queue');
    await start_next(turns + 3);
    expect(prompt_texts().at(-1)).not.toContain('just before the cut');
    await send('question', 'steer');
    // A Ticket that takes no work, or that has a new conversation, stays quiet.
    const change_ticket = (change: string) =>
      f.database.write((tx) => tx.run(`UPDATE tickets SET ${change} WHERE id=?`, [ticket.id]));
    const { stage } = read(f.database, ticket.id);
    const recover = () => recover_conversations(f.core, f.database, { conversation_ids: ['core'] });
    change_ticket('is_backlogged=1');
    await cut(end);
    change_ticket("is_backlogged=0,stage='done'");
    await recover();
    change_ticket(`stage='${stage}',conversation_id=NULL`);
    await recover();
    expect(f.prompts).toHaveLength(turns + 3);
    change_ticket("conversation_id='core'");
    const recovering = recover();
    await vi.waitFor(() => expect(f.prompts).toHaveLength(turns + 4), { timeout: 10_000 });
    expect(prompt_texts().at(-1)).toMatch(
      /just before the cut[\s\S]*question[\s\S]*Inspect the interrupted work/,
    );
    expect(prompt_texts().at(-1)).not.toMatch(/maybe read|hello/);
    const refused = f.prompts.at(-1)!;
    await vi.waitFor(() => expect(f.mailbox.has_waiter(refused.command_id)).toBe(true));
    await f.finish(
      {
        command_id: refused.command_id,
        child: f.reference,
        disposition: 'refused',
        result: { error_type: 'PromptRefused', error_message: 'too large' },
      },
      refused,
    );
    await recovering;
    void send('after the refusal', 'queue');
    await start_next(turns + 5);
    expect(prompt_texts().at(-1)).not.toContain('question');
  } finally {
    await f.close();
  }
}, 30_000);
