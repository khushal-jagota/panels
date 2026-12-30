/** Risks: deltas are dropped during an outage, outside the durable event sequence, and a key that an agent prints is saved. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  AgentTurnStarted,
  BackgroundTaskStarted,
  NativeTimersReported,
  AgentMessageCompleted,
  AgentMessageDelta,
  ModelThinkingHappened,
  ToolCallProgress,
  ToolCallFinished,
  TurnEnded,
  BackendPromptAccepted,
  BackendSteerAccepted,
  BackendSteerRefused,
} from '../../../conversation/backends/contracts.ts';
import { text_message_content } from '../../../conversation/message_content.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { row_envelope } from '../storage/envelopes.ts';
import type { BackendEvent, ChildCommand, QueuedEnvelope } from '../../wire.generated.ts';
import { decode_event_arguments } from '../../backend_events.ts';
import type { MachineNativeChildrenContract, MachineRunningChild } from './contracts.ts';
import { MachineCommandService } from './service.ts';
import { recorded_failure_detail } from '../../../conversation/logic/backend_events.ts';
import { shortened } from '../../../drivers/codex/runtime/events.ts';
import { MAX_TOOL_DETAIL_CHARACTERS } from '../configuration.ts';
import { MachineRunnerEvents } from './events.ts';
import { create_machine_output_publication } from './publication.ts';
import { MachineSourceWork } from './source_work.ts';
import { MachineChildState } from './state.ts';
import { MachinePresence } from '../transport/presence.ts';
import { dispatch_command } from './commands.ts';
import type { MachineCommandDependencies, MachineCommandWork } from './command_contracts.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { PROTOCOL_VERSION } from '../../../execution_configuration.ts';

test('offline event publication preserves every delta and its order with completed output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'machine-events-'));
  const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });
  const clock = {
    monotonic: () => performance.now() / 1000,
    now_ns: () => BigInt(Date.now()) * 1_000_000n,
  };
  const failures: unknown[] = [];
  let store = await OutboxStore.open(root, clock, stop_options(), (error) => failures.push(error));
  const reference = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'one' };
  const turn = { conversation_id: 'one', turn_number: 1, generation: 'turn' };
  const capability = 'Zq7_'.repeat(10) + 'end';
  const machine_credential = 'mK4-'.repeat(10) + 'end';
  const agent_sign_in = 'pT9_'.repeat(20) + 'end';
  const child = {
    reference,
    capability,
    active_turn: turn,
    open_tool_calls: new Set(),
  } as unknown as MachineRunningChild;
  const state = new MachineChildState();
  const sources = new MachineSourceWork(state, () => false);
  try {
    const events = new MachineRunnerEvents({
      state,
      sources,
      native_children: { get: () => child } as unknown as MachineNativeChildrenContract,
      publication: create_machine_output_publication(store),
      secrets: () => [
        ['MACHINE_CREDENTIAL', machine_credential],
        ['AGENT_SIGN_IN', agent_sign_in],
      ],
    });
    const sink = events.event_sink(reference);
    for (let index = 0; index < 70; index++)
      await sink.report(turn, new AgentMessageDelta({ text_delta: String(index) }));
    await sink.report(turn, new ModelThinkingHappened());
    // Invented keys, in parts so that no scanner takes this file for a leak.
    const body = 'a1B2'.repeat(24);
    const pem_line = 'MIIE'.repeat(16);
    const pem = (kind: string) => `-----BEGIN ${kind}PRIVATE KEY-----`;
    const openai = `sk-${body.slice(0, 48)}`;
    const aws = `AKIA${'Q7'.repeat(8)}`;
    const keys = [
      ...['gho', 'ghp', 'ghu', 'ghs', 'ghr'].map((prefix) => `${prefix}_${body.slice(0, 36)}`),
      `ghs_${'1234567'}_eyJ${body}.${body}.${body}`,
      `eyJ${body}.eyJ${body}.${body}`,
      `github_pat_${body.slice(0, 22)}_${body.slice(0, 59)}`,
      `sk-ant-${'api03'}-${body}`,
      `sk-${'proj'}-${body}`,
      openai,
      `xoxb-${'123456789012'}-${body.slice(0, 24)}`,
      aws,
      `AI${'za'}${body.slice(0, 35)}`,
      `ya${'29'}.${body}`,
      `ya${'29'}.c.${body}`,
      `1//${'0'}${body}`,
      `AQ.${'Ab'}${body.slice(0, 48)}`,
      `${pem('RSA ')}\n${pem_line}\n${pem_line}\nMIIE==\n-----END RSA PRIVATE KEY-----`,
      `${pem('')}\n+MC4C${pem_line.slice(4)}\n+-----END PRIVATE KEY-----`,
      `${pem('EC ')}\nMHcC${pem_line.slice(4)}\n${pem_line}\n-----END EC PRIVATE KEY-----`,
      // A file read with line numbers, and shown inside JSON text.
      `${pem('')}\\n     2\\t${pem_line}\\n     3\\t${pem_line}`,
    ];
    const normal = [
      'gho_… and ghp_xxxx, sk-ant-…, sk-..., xoxb-your-token-goes-here, AKIA…',
      "const row = document.querySelector('.sk-loading-spinner-container-large-with-shadow');",
      'task-0123456789abcdef0123456789abcdef',
      `const start = '${pem('')}'; const end = '-----END PRIVATE KEY-----';`,
      'unidentified Zq7_',
      // Near misses of the Google forms: too short, or inside a path or a longer word.
      `AI${'za'}${body.slice(0, 34)} x${'AIza'}${body.slice(0, 35)} ya29.short`,
      `https://host.test/v1//${'0'}${body} 1//${'0'}${body.slice(0, 20)} AQ.Ab.${body}`,
      `grep "${pem('')}" src\n/home/user/${'folder/'.repeat(12)}a.ts\nindex ${'0a1b'.repeat(16)}`,
    ].join('\n');
    const printed = `\u001b[32m${openai}\u001b[0m Credential=${aws}/20261222/x\n${keys.map((key) => `{"out":"a\\n${key}"}`).join('\n')}\n${normal}`;
    const hidden = `\u001b[32m[redacted]\u001b[0m Credential=[redacted]/20261222/x\n${keys.map(() => '{"out":"a\\n[redacted]"}').join('\n')}\n${normal}`;
    const own = `PLAN_EXECUTOR_CAPABILITY=${capability}\n{"credential":"${machine_credential}"}\nBearer ${agent_sign_in}\n`;
    const own_hidden =
      'PLAN_EXECUTOR_CAPABILITY=[redacted:PLAN_EXECUTOR_CAPABILITY]\n{"credential":"[redacted:MACHINE_CREDENTIAL]"}\nBearer [redacted:AGENT_SIGN_IN]\n';
    await sink.report(
      turn,
      new ToolCallProgress({
        tool_call_id: 'tool',
        detail: own + printed,
      }),
    );
    // The length cut falls inside this key.
    const filler = '. '.repeat(MAX_TOOL_DETAIL_CHARACTERS / 2 - 15);
    await sink.report(
      turn,
      new ToolCallFinished({
        tool_call_id: 'tool',
        tool_call_status: 'completed',
        detail: filler + keys[0],
      }),
    );
    await sink.report(
      turn,
      new AgentMessageCompleted({ content: text_message_content(own + printed) }),
    );
    await sink.report(turn, new TurnEnded({ ending: 'failed', error_summary: own + printed }));
    await sources.finish();
    await store.stop(stop_options());
    await store.settled();
    store = await OutboxStore.open(root, clock, stop_options(), (error) => failures.push(error));
    const envelopes: QueuedEnvelope[] = [];
    while (store.pending_count()) {
      for (const row of store.pending()) {
        envelopes.push(row_envelope(store.sender_id, row));
        await store.acknowledge(row.submission_id, store.sender_id, Buffer.from('{}'), () => {});
      }
    }
    expect(envelopes.map((envelope) => envelope.sequence)).toEqual(
      Array.from({ length: 75 }, (_, index) => index + 1),
    );
    expect(envelopes.map((envelope) => envelope.payload.method)).toEqual([
      ...Array.from({ length: 70 }, () => 'agent_message_delta'),
      'model_thinking_happened',
      'tool_call_progress',
      'tool_call_finished',
      'agent_message_completed',
      'turn_ended',
    ]);
    expect(
      envelopes
        .slice(0, 70)
        .map((envelope) => (envelope.payload.arguments as { text_delta: string }).text_delta),
    ).toEqual(Array.from({ length: 70 }, (_, index) => String(index)));
    expect(envelopes.slice(71).map((envelope) => envelope.payload.arguments)).toMatchObject([
      { detail: own_hidden + hidden },
      { detail: `${filler}[redacted]` },
      { content: [{ text: own_hidden + hidden }] },
      { error_summary: own_hidden + hidden },
    ]);
    const { error_outcome } = await import('./logic/outcomes.ts');
    expect(
      error_outcome({ child: reference } as ChildCommand, new Error(printed)).result.error_message,
    ).toBe(hidden);
    expect(
      error_outcome({ child: reference } as ChildCommand, new Error(`Refused ${agent_sign_in}`), [
        ['AGENT_SIGN_IN', agent_sign_in],
      ]).result.error_message,
    ).toBe('Refused [redacted:AGENT_SIGN_IN]');
    // Codex text and failure text are cut before they reach the sink.
    expect(shortened(`${'. '.repeat(90)}${keys[0]}`, 200)).toBe(`${'. '.repeat(90)}[redacted]`);
    expect(recorded_failure_detail(`Refused ${keys[0]}`)).toBe('Refused [redacted]');
    expect(failures).toEqual([]);
  } finally {
    await store.stop(stop_options());
    await store.settled();
    await rm(root, { recursive: true, force: true });
  }
});

test('agent turn start waits for its durable receipt and installs the allocated token', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-turn-receipt-'));
  const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });
  const store = await OutboxStore.open(
    root,
    {
      monotonic: () => performance.now() / 1000,
      now_ns: () => BigInt(Date.now()) * 1_000_000n,
    },
    stop_options(),
    () => {},
  );
  const { GatewayOutbox, waiting_agent } = await import('../ipc/outbox.ts');
  const gateway = new GatewayOutbox(store);
  const reference = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'one' };
  const token = { conversation_id: 'one', turn_number: 2 };
  const cancelled_tokens: unknown[] = [];
  const cancel = vi.fn(async () => {
    cancelled_tokens.push(child.active_turn);
  });
  const write_prompt = vi.fn(
    async () => new BackendPromptAccepted({ composed_content_delivered: true }),
  );
  const steer = vi.fn(
    async (): Promise<BackendSteerAccepted | BackendSteerRefused> =>
      new BackendSteerRefused({ refusal_reason: 'no_running_turn_to_steer_into' }),
  );
  const fresh_copy_delivered = vi.fn();
  const child = {
    reference,
    capability: 'second-child-capability',
    notice: { text: 'Fresh checkout', delivered: fresh_copy_delivered },
    active_turn: null,
    pending_agent_turn: null,
    lock: new FifoLock(),
    native: { cancel_running_turn: cancel, write_prompt, steer },
    background_task_ids: new Set(),
    open_tool_calls: new Set(),
  } as unknown as MachineRunningChild;
  const state = new MachineChildState();
  const sources = new MachineSourceWork(state, () => false);
  const presence = new MachinePresence({
    application_revision: 'candidate',
    executor_incarnation: 'inc',
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
  });
  const confirm = vi.fn((id: string, signal: AbortSignal) =>
    gateway.wait_confirmed(id, 10, signal),
  );
  try {
    const sink = new MachineRunnerEvents({
      state,
      sources,
      native_children: { get: () => child } as unknown as MachineNativeChildrenContract,
      publication: create_machine_output_publication(store),
      secrets: () => [],
      supports_agent_turns: () => presence.agent_started_turns,
      supports_native_timers: () => presence.native_timers,
      confirm_agent_turn: confirm,
    }).event_sink(reference);
    expect(await sink.start_agent_turn!('Old home')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(store.pending_count()).toBe(0);
    presence.accepted(true);
    state.seal_admission();
    expect(await sink.start_agent_turn!('During update')).toBeNull();
    state.resume_admission();
    let settled = false;
    const started = sink.start_agent_turn!('Sub-agent finished').then((value) => {
      settled = true;
      return value;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(child.active_turn).toBeNull();
    const row = store.pending()[0]!;
    const envelope = row_envelope(store.sender_id, row);
    expect(envelope.payload).toMatchObject({
      turn: null,
      method: 'agent_turn_started',
      arguments: { reason: 'Sub-agent finished' },
    });
    const report_failure = vi.fn();
    const dependencies = {
      incarnation: 'inc',
      journal: { async finish() {} },
      report_failure,
      state,
      native_children: { get: () => child, is_retiring: () => false },
    } as unknown as MachineCommandDependencies;
    const cancel_command = {
      command_id: 'cancel',
      child: reference,
      turn: token,
      operation: 'cancel_running_turn',
      arguments: { kind: 'cancel_running_turn' },
    } as const;
    const commands = new MachineCommandService(dependencies);
    const send_steer = (turn_number: number) =>
      commands.run({
        command_id: `steer-${turn_number}`,
        child: reference,
        turn: { conversation_id: 'one', turn_number },
        operation: 'steer',
        arguments: {
          kind: 'steer',
          content: [{ text: 'Old turn' }],
          sender_content: [{ text: 'Old turn' }],
          sender_label: 'Owner',
        },
      });
    const stale_steer = await send_steer(1);
    expect(stale_steer.result).toMatchObject({
      kind: 'steer_refused',
      refusal_reason: 'no_running_turn_to_steer_into',
    });
    expect(steer).toHaveBeenCalledWith(
      expect.anything(),
      [{ text: 'Fresh checkout\n\nOld turn' }],
      expect.objectContaining({ sender_content: [{ text: 'Old turn' }] }),
    );
    expect(fresh_copy_delivered).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    const cancellation = dispatch_command(
      dependencies,
      cancel_command,
      new Map(),
      {} as MachineCommandWork,
      () => {},
    );
    const replacement = cancellation.then(() =>
      dispatch_command(
        dependencies,
        {
          command_id: 'replacement',
          child: reference,
          turn: { conversation_id: 'one', turn_number: 3 },
          operation: 'write_prompt',
          arguments: {
            kind: 'write_prompt',
            content: [{ text: 'Send now' }],
            sender_content: [{ text: 'Send now' }],
            sender_label: 'Owner',
            sender_message_count: 1,
            mode: 'queue',
            model_change: null,
            reasoning_effort_change: null,
          },
        },
        new Map(),
        {} as MachineCommandWork,
        () => {},
      ),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cancel).not.toHaveBeenCalled();
    expect(write_prompt).not.toHaveBeenCalled();
    expect(child.lock.locked).toBe(false);
    const receipt = {
      sender_id: store.sender_id,
      submission_id: row.submission_id,
      disposition: 'accepted' as const,
      result: { applied: true, turn: token },
      accepted_at_vps_ms: Date.now(),
    };
    await store.acknowledge(
      row.submission_id,
      store.sender_id,
      Buffer.from(JSON.stringify(receipt)),
      () => gateway.notify_confirmed(receipt),
    );
    expect(await started).toEqual(token);
    await replacement;
    expect(write_prompt).toHaveBeenCalledWith(
      expect.anything(),
      [{ text: 'Fresh checkout\n\nSend now' }],
      expect.objectContaining({ sender_content: [{ text: 'Send now' }] }),
    );
    expect(fresh_copy_delivered).toHaveBeenCalledOnce();
    expect(cancelled_tokens).toEqual([token]);
    // Risk: an agent waits for the home again, and its new request counts as one that arrived.
    const agent = waiting_agent({ ...child, owner: { kind: 'chief' } }, sources, gateway);
    const wait = () => agent.write_later('/api/invented', {}, 'one-wait');
    expect([await wait(), await wait()]).toEqual([true, true]);
    expect(store.pending_count()).toBe(1);
    const told = { ...receipt, submission_id: 'one-wait' };
    await store.acknowledge('one-wait', store.sender_id, Buffer.from(JSON.stringify(told)), () =>
      gateway.notify_confirmed(told),
    );
    expect(await wait()).toBe(false);
    const stale_cancel = await commands.run({ ...cancel_command, command_id: 'late-cancel' });
    expect(report_failure).not.toHaveBeenCalled();
    expect(stale_cancel).toMatchObject({
      disposition: 'refused',
      result: { reason: 'cancel_turn_no_longer_active' },
    });
    expect(cancelled_tokens).toEqual([token]);
    expect(child.active_turn).toEqual({ conversation_id: 'one', turn_number: 3 });
    const delivered = vi.fn();
    child.notice = { text: 'New checkout', parts: [], delivered };
    steer.mockResolvedValueOnce(new BackendSteerAccepted());
    expect((await send_steer(3)).result).toMatchObject({ kind: 'steer_accepted' });
    expect(steer).toHaveBeenLastCalledWith(
      expect.anything(),
      [{ text: 'New checkout\n\nOld turn' }],
      expect.anything(),
    );
    expect(delivered).toHaveBeenCalledOnce();
    await sink.report(child.active_turn!, new TurnEnded({ ending: 'completed' }));
    expect(child.active_turn).toBeNull();
    expect(store.pending().map((row) => row_envelope(store.sender_id, row).payload.method)).toEqual(
      ['turn_ended'],
    );
    presence.accepted();
    expect(await sink.start_agent_turn!('Server changed')).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    presence.accepted(true);
    presence.failed('Connection lost');
    expect(await sink.start_agent_turn!('Offline home')).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    await sink.report(
      token,
      new AgentMessageCompleted({ content: text_message_content('ordinary turn') }),
    );
    await sink.report(
      null,
      new BackgroundTaskStarted({
        task_id: 'archive',
        task_description: 'Check archive',
        parent_task_id: 'study',
        tool_call_id: 'call-1',
        run_id: 'run-1',
      }),
    );
    expect(
      decode_event_arguments(
        row_envelope(store.sender_id, store.pending().at(-1)!).payload as BackendEvent,
      ),
    ).toMatchObject({ parent_task_id: 'study', tool_call_id: 'call-1', run_id: 'run-1' });
    await sink.report(null, new NativeTimersReported({ timers_can_fire: true }));
    expect(sink.admits_native_timers!()).toBe(false);
    presence.accepted(true, true);
    expect(sink.admits_native_timers!()).toBe(true);
    await sink.report(null, new NativeTimersReported({ timers_can_fire: true }));
    expect(store.pending().map((row) => row_envelope(store.sender_id, row).payload.method)).toEqual(
      [
        'turn_ended',
        'agent_message_completed',
        'background_task_started',
        'native_timers_reported',
      ],
    );
    const timer_abort = new AbortController();
    const timer_start = sink.start_agent_turn!('A timer fired', timer_abort.signal, {
      native_timer: true,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const timer_payload = row_envelope(store.sender_id, store.pending().at(-1)!).payload;
    expect(decode_event_arguments(timer_payload as BackendEvent)).toEqual(
      new AgentTurnStarted({ reason: 'A timer fired', native_timer: true }),
    );
    timer_abort.abort();
    expect(await timer_start).toBeNull();
    presence.accepted(true);
    const shutdown = new AbortController();
    const offline = sink.start_agent_turn!('During shutdown', shutdown.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    shutdown.abort();
    expect(await offline).toBeNull();
    expect(child.active_turn).toBeNull();
    await sources.finish();
  } finally {
    await store.stop(stop_options());
    await store.settled();
    await rm(root, { recursive: true, force: true });
  }
});

test('regenerated synthetic prompt failure keeps its identity across outbox restart', async () => {
  const { owed_outputs } = await import('./logic/outcomes.ts');
  const { decode_value } = await import('../../protocol.ts');
  const { InboxStore } = await import('../../data/inbox.ts');
  const { fixture } = await import('../../../tests/ticket_fixture.ts');
  const { ORIGINAL_MAC_MACHINE_ID } = await import('../../../execution_identity.ts');
  const database = fixture();
  const identity = {
    executor_incarnation: 'inc',
    application_revision: 'test',
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    connection_generation: 0,
  };
  database.write((tx) => {
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,0,?)',
      [identity.executor_incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run('INSERT OR REPLACE INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      identity.executor_incarnation,
    ]);
  });
  const inbox = new InboxStore(database, {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
  } as import('../../home_files.ts').FileStaging);
  const root = await mkdtemp(join(tmpdir(), 'machine-failure-replay-'));
  const stop = () => ({ deadline: performance.now() / 1000 + 10 });
  const clock = {
    monotonic: () => performance.now() / 1000,
    now_ns: () => BigInt(Date.now()) * 1_000_000n,
  };
  const failures: unknown[] = [];
  let store = await OutboxStore.open(root, clock, stop(), (error) => failures.push(error));
  const child = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'one' };
  const command = decode_value(
    {
      command_id: 'prompt',
      child,
      operation: 'write_prompt',
      turn: { conversation_id: 'one', turn_number: 1, generation: 'turn' },
      arguments: {
        kind: 'write_prompt',
        content: [{ type: 'text', text: 'hello' }],
        sender_content: [{ type: 'text', text: 'hello' }],
        sender_label: 'Owner',
        mode: 'queue',
      },
    },
    'ChildCommand',
  );
  const outcome = decode_value(
    {
      command_id: 'prompt',
      child,
      disposition: 'refused',
      result: {
        error_type: 'NeedsRebind',
        error_message: 'stopped',
        synthetic_prompt_failure_version: 1,
      },
    },
    'CommandOutcome',
  );
  try {
    const first = owed_outputs(command, outcome)[0]!;
    await create_machine_output_publication(store).add(first);
    const original = row_envelope(store.sender_id, store.pending()[0]!);
    let deliveries = 0;
    const write = () => {
      deliveries++;
      return { applied: true };
    };
    const receipt = inbox.accept(original, write, 1, { identity });
    await store.acknowledge(
      first.submission_id,
      store.sender_id,
      Buffer.from(JSON.stringify(receipt)),
      () => {},
    );
    await store.stop(stop());
    await store.settled();
    store = await OutboxStore.open(root, clock, stop(), (error) => failures.push(error));
    const replay = owed_outputs(command, outcome)[0]!;
    await create_machine_output_publication(store).add(replay);
    expect(store.pending_count()).toBe(1);
    const envelope = row_envelope(store.sender_id, store.pending()[0]!);
    expect(envelope.submission_id).toBe(first.submission_id);
    expect(envelope.sequence).toBeGreaterThan(original.sequence);
    expect(envelope.payload.arguments).toMatchObject({ synthetic_prompt_failure: 'refused' });
    expect(inbox.accept(envelope, write, 2, { identity })).toEqual(receipt);
    expect(deliveries).toBe(1);
    const legacy = owed_outputs(command, {
      ...outcome,
      result: { error_type: 'NeedsRebind', error_message: 'stopped' },
    })[0]!;
    expect(legacy.payload.arguments).not.toHaveProperty('synthetic_prompt_failure');
    expect(failures).toEqual([]);
  } finally {
    await store.stop(stop());
    await store.settled();
    await rm(root, { recursive: true, force: true });
  }
});
