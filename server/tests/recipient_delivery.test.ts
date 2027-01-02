/** Shared admission and recovery risks that isolated receipt and claim tests do not cover. */
import { expect, test, vi } from 'vitest';
import { routes as button_routes } from '../action_buttons/routes.ts';
import { seed_card } from '../conversation/account_readings/fixture.ts';
import { add_account } from '../agent_accounts/index.ts';
import { createApp } from '../app.ts';
import { create_manager } from '../managers/data.ts';
import { routes as message_routes } from '../message_delivery/routes.ts';
import { mark } from '../agent_sign_ins/data.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { scripted_instance_controls } from '../drivers/testing/registry.ts';
import { ScriptedChild } from '../conversation/testing/scripted_child.ts';
import { setup } from './conversation_core_fixture.ts';
import { OUTPUT_LINE_LIMIT_REASON } from '../conversation/backends/safe_failures.ts';
import {
  ConversationLinkLock,
  configure_conversation_start,
  reset_agent_conversation,
} from '../runtime/conversation_start.ts';
import {
  begin_recipient_lifecycle,
  recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { send_message } from '../message_delivery/service.ts';
import { notification_payload } from '../notifications/payload.ts';
import { register_device } from '../notifications/apns_data.ts';
import type { PendingAPNsDelivery } from '../notifications/contracts.ts';
import { initialize_notifications } from '../notifications/data.ts';
import { NotificationLoop } from '../notifications/runtime.ts';
import { owner_send_outcome, run_owner_send } from '../message_delivery/owner_sends.ts';
import { delivery_fate_json } from '../conversation/http.ts';
import {
  AgentMessageEventPayload,
  PromptEventPayload,
  ToolCallStartedEventPayload,
  ToolCallFinishedEventPayload,
  MessageToOwnerEventPayload,
} from '../conversation/events.ts';
import { read_page } from '../conversation/views/data/storage.ts';
import { read_conversation_state, read_unread_messages } from '../conversation/reads.ts';
import { CHIEF, OWNER, PlannerError, type Principal } from '../core/contracts.ts';
import { buildClock, type Clock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import {
  ConversationStartRequest,
  PromptDeliveryQueued,
  PromptDispatchDecision,
} from '../conversation/contracts.ts';
import { MessageFile, text_message_content } from '../conversation/message_content.ts';
import {
  reconcile_recipient_message,
  resume_recipient_deliveries,
} from '../message_delivery/recovery.ts';
import {
  begin_message_attempt,
  decode_message,
  accepted_unplaced_messages,
  drop_settled_words,
  link_message_command,
  message_attempts,
  message_command_is_current,
  message_row,
  queue_message,
  with_message_attempts,
} from '../message_delivery/data/messages.ts';
import { confirm_remote_child_termination } from '../conversation/runtime/remote.ts';
import { fixture } from './ticket_fixture.ts';
import {
  AgentNotInstalled,
  BackendSteerAccepted,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  NeedsRebind,
  TurnEnded,
  type BackendChild,
  VendorSessionCursorRebound,
} from '../conversation/backends/contracts.ts';
import { createDatabase } from '../core/database/index.ts';
import { row_body } from '../conversation/views/logic/bodies.ts';

test('a definite synthetic refusal receives a receipt while its prompt is reserved', async () => {
  const f = setup({ behavior: { barrier: 'native' } });
  await f.start();
  const sending = f.send('reserved', 'reserved');
  const child = await f.child;
  await child.wait_for_barrier('native');
  const state = f.core.conversations.get('core')!;
  const reference = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'core' };
  const token = state.reserved_turn!.token;
  state.retained_child_reference = reference;
  try {
    let receipts = 0;
    const result = await f.core.take_backend_event(token, new TurnEnded({ ending: 'failed' }), {
      conversation_id: 'core',
      refused_prompt_child: reference,
      in_commit: (_tx, take) => {
        receipts++;
        return { result: take(), taken: true, written: [] };
      },
    });
    expect(result.result).toEqual({ applied: false });
    expect(receipts).toBe(1);
    expect(state.reserved_turn?.token).toEqual(token);
  } finally {
    state.retained_child_reference = null;
    await child.release('native');
    await sending;
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

test('an unmarked failed event waits for the prompt outcome', async () => {
  const f = setup({ behavior: { barrier: 'native' } });
  await f.start();
  const sending = f.send('possibly delivered', 'legacy');
  const child = await f.child;
  await child.wait_for_barrier('native');
  const token = f.core.conversations.get('core')!.reserved_turn!.token;
  let settled = false;
  const event = f.core
    .take_backend_event(token, new TurnEnded({ ending: 'failed' }), {
      conversation_id: 'core',
      in_commit: (_tx, take) => ({ result: take(), taken: true, written: [] }),
    })
    .then((result) => {
      settled = true;
      return result;
    });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    await child.release('native');
    await sending;
    expect((await event).result).toEqual({ applied: true });
    expect((await child.inspect()).delivered_text).toEqual(['Role\n\npossibly delivered']);
  } finally {
    await child.release('native').catch(() => {});
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

async function complete_background_run(fixture: ReturnType<typeof setup>, run_id: string) {
  const state = fixture.core.conversation_state('core')!;
  scripted_instance_controls(
    fixture.core.options.backend_registry,
    state.record.backend_key,
  ).capabilities.turns.wakesOnBackgroundCompletion = false;
  const task = { task_id: 'agent:shared', run_id };
  await fixture.core.take_backend_event(
    null,
    new BackgroundTaskStarted({ ...task, task_description: 'Check' }),
    { conversation_id: 'core' },
  );
  await fixture.core.take_backend_event(
    null,
    new BackgroundTaskEnded({ ...task, task_status: 'completed' }),
    { conversation_id: 'core' },
  );
}

test('a Manager reset retry retains the conversation until cleanup is proven', async () => {
  const f = setup();
  await f.start();
  const target = { kind: 'manager' as const, id: 'manager-test' };
  const key = 'manager_manager-test';
  f.database.write((tx) => {
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [key, 'core']);
  });
  const kill = vi.spyOn(f.core, 'kill_for_agent_reset');
  try {
    kill.mockRejectedValueOnce(new PlannerError('retry_later', 'cleanup unproven'));
    await expect(reset_agent_conversation(f.core, f.database, key)).rejects.toThrow(
      'cleanup unproven',
    );
    expect(f.database.read((sql) => recipient_lifecycle(sql, target).retiring)).toBe(1);
    expect(
      f.database.read(
        (sql) =>
          sql.get<{ conversation_id: string }>(
            'SELECT conversation_id FROM agents WHERE agent_key=?',
            [key],
          )?.conversation_id,
      ),
    ).toBe('core');
    // Retirement blocks a wake prompt, but the live child can still report its result.
    await complete_background_run(f, 'retiring');
    expect(f.store.read_events_after('core', 0).at(-1)?.kind).toBe('background_task_ended');
    expect(f.core.conversation_state('core')!.held_prompts).toEqual([]);
    const reopened = createDatabase(f.database_path);
    try {
      expect(await reset_agent_conversation(f.core, reopened, key)).toBe('core');
      // The completed run remains in the original history after the conversation unlinks.
      expect(
        f.store.read_events_after('core', 0).filter((row) => row.kind === 'background_task_ended'),
      ).toMatchObject([
        {
          payload: {
            task_id: 'agent:shared',
            run_id: 'retiring',
            task_description: 'Check',
            task_status: 'completed',
          },
        },
      ]);
    } finally {
      reopened.close();
    }
    expect(f.database.read((sql) => recipient_lifecycle(sql, target).retiring)).toBe(0);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

test('a reset does not take over an unidentified recipient lifecycle', async () => {
  const f = setup();
  await f.start();
  const target = { kind: 'manager' as const, id: 'unknown-lifecycle' };
  const key = 'manager_unknown-lifecycle';
  f.database.write((tx) => {
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [key, 'core']);
    begin_recipient_lifecycle(tx, target);
  });
  try {
    await expect(reset_agent_conversation(f.core, f.database, key)).rejects.toThrow(
      'cannot be identified safely',
    );
    expect(f.database.read((sql) => recipient_lifecycle(sql, target).retiring)).toBe(1);
    expect(
      f.database.read(
        (sql) =>
          sql.get<{ conversation_id: string }>(
            'SELECT conversation_id FROM agents WHERE agent_key=?',
            [key],
          )?.conversation_id,
      ),
    ).toBe('core');
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

test('a normal Manager reset still starts a new conversation during prompt admission', async () => {
  const f = setup({ behavior: { barrier: 'native' } });
  await f.start();
  const key = 'manager_normal-reset';
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [key, 'core']),
  );
  const sending = f.send('normal prompt', 'normal-prompt');
  const child = await f.child;
  await child.wait_for_barrier('native');
  try {
    const reset = reset_agent_conversation(f.core, f.database, key);
    await child.release('native');
    await sending;
    expect(await reset).toBeNull();
    expect(
      f.database.read(
        (sql) =>
          sql.get<{ conversation_id: string | null }>(
            'SELECT conversation_id FROM agents WHERE agent_key=?',
            [key],
          )?.conversation_id,
      ),
    ).toBeNull();
  } finally {
    await child.release('native').catch(() => {});
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

async function first_manager_reset_after_a_recovery(path: 'direct' | 'queued' | 'healthy') {
  const f = setup();
  await f.start();
  const key = 'manager_recovered';
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [key, 'core']),
  );
  try {
    const sending = f.send('first', 'first');
    const broken: BackendChild = await f.child;
    vi.spyOn(broken, 'write_prompt').mockRejectedValueOnce(
      new NeedsRebind('The agent process ended.', { failed_child_recovery: true }),
    );
    expect((await sending).constructor.name).toBe('PromptDeliveryStarted');
    expect(f.children).toHaveLength(2);
    const recovered = f.children[1] as BackendChild & (typeof f.children)[number];
    if (path === 'healthy') {
      expect(await reset_agent_conversation(f.core, f.database, key)).toBe('core');
      // A fixed cause that ends each agent before the prompt is refused as a failed start. A Worker
      // step stops on that reason, where a plain write refusal opens the next attempt.
      for (const [name, agents, retires] of [
        ['NeedsRebind', 2, true],
        ['NeedsRebind', 1, false],
        ['PromptWriteRefused', 1, true],
      ] as const) {
        const g = setup({ behavior: { error: { name, message: OUTPUT_LINE_LIMIT_REASON } } });
        if (!retires) vi.spyOn(g.core, 'retire_child_for_rebind').mockResolvedValueOnce(false);
        try {
          await g.start();
          expect(await g.send('unsent', 'unsent')).toMatchObject({
            refusal_reason: 'backend_did_not_start',
          });
          expect(g.store.sender_message_outcome('core', 'unsent')!.payload).toMatchObject({
            kind: 'prompt_delivery_refused',
            refusal_detail: OUTPUT_LINE_LIMIT_REASON,
          });
          expect(g.children).toHaveLength(agents);
        } finally {
          await g.core.shutdown({ deadline: performance.now() / 1000 + 10 });
        }
      }
      return;
    }
    if (path === 'queued')
      expect(await f.send('again', 'again')).toBeInstanceOf(PromptDeliveryQueued);
    else {
      await recovered.finish();
      await vi.waitFor(() => expect(f.core.runtime_turn('core')).toBeNull());
    }
    await recovered.stop();
    await confirm_remote_child_termination(f.core, recovered.reference!);
    if (path === 'direct') await f.send('again', 'again');
    await f.core.wait_until_quiescent();
    const events = f.store.read_events_after('core', 0).map(({ payload }) => payload);
    expect(events).toContainEqual(
      expect.objectContaining(
        path === 'direct'
          ? { kind: 'prompt_delivery_refused', saved_session_missing: true }
          : {
              kind: 'system_notice',
              notice_text: expect.stringMatching(/saved session.*missing/),
            },
      ),
    );
    expect(f.children).toHaveLength(2);
    // Both rows tell clients that no retry and no other model can help.
    if (path === 'direct')
      for (const kind of ['prompt_delivery_refused', 'turn_ended'])
        expect(
          row_body(
            events.findLast((event) => event.kind === kind)!,
            { created_at: 1 },
          ),
        ).toMatchObject({ kind: expect.any(String), saved_session_missing: true });
    expect(await reset_agent_conversation(f.core, f.database, key)).toBeNull();
    await f.core.start_conversation(
      new ConversationStartRequest({
        account_id: 'codex',
        conversation_id: 'fresh',
        model: 'model',
        workspace_folder: '/workspace',
      }),
    );
    await f.core.send('fresh', text_message_content('hello'), {
      sender_label: 'Owner',
      sender_message_id: 'hello',
    });
    expect(f.children).toHaveLength(3);
    expect((await f.children[2].inspect()).delivered_text).toEqual(['hello']);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
}
// Risk: an agent recovers, then loses its session before its ID is saved. The mark of the healthy
// recovery then keeps the lost conversation, and New conversation needs a second press.
// The 'healthy' case proves that the mark still protects a recovered conversation.
test('the first Manager reset after a recovery starts anew only without a session', async () => {
  for (const path of ['direct', 'queued', 'healthy'] as const)
    await first_manager_reset_after_a_recovery(path).catch((cause: unknown) => {
      throw new Error(`${path} failed`, { cause });
    });
});

// Existing native-receipt tests do not interleave two producers through the admission lock.
// Reuse their scripted process. The second conversation proves the absence of a global wait.
test('durable admission releases two senders and another recipient before a native receipt', async () => {
  const f = setup({ behavior: { barrier: 'native' } });
  await f.start();
  const lock = new ConversationLinkLock();
  const first = lock.run(() => f.send('first', 'first'));
  const child = await f.child;
  await child.wait_for_barrier('native');
  try {
    const duplicate = lock.run(() => f.send('first', 'first'));
    expect(await lock.run(() => f.send('second', 'second'))).toBeInstanceOf(PromptDeliveryQueued);
    expect(
      f.database
        .read((sql) =>
          sql.all<{ message_id: string }>('SELECT message_id FROM messages ORDER BY message_order'),
        )
        .map((row) => row.message_id),
    ).toEqual(['first', 'second']);
    await f.core.start_conversation(
      new ConversationStartRequest({
        account_id: 'codex',
        conversation_id: 'other',
        model: 'model',
        workspace_folder: '/workspace',
      }),
    );
    const independent = f.core.send('other', text_message_content('independent'), {
      sender_label: 'Owner',
      sender_message_id: 'independent',
    });
    await vi.waitFor(() => expect(f.children).toHaveLength(2));
    await f.children[1].wait_for_barrier('native');
    await f.children[1].release('native');
    await independent;
    expect((await f.children[1].inspect()).delivered_text).toEqual(['independent']);
    await child.release('native');
    await Promise.all([first, duplicate]);
    expect((await child.inspect()).delivered_text).toEqual(['Role\n\nfirst']);
  } finally {
    await child.release('native');
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Previous restart tests prove uncertainty, but do not restore the held line for every sender.
test('restart restores held prompts in order and delivers their real content once', async () => {
  // A cursor-resuming driver reports a cursor on its first start, so the restart resumes that saved
  // session rather than looking like a conversation that lost its binding.
  const f = setup({ binds_session_cursor: true });
  await f.start();
  await f.send('running');
  await (
    await f.child
  ).emit(new VendorSessionCursorRebound({ vendor_session_cursor: 'saved' }), null);
  await f.send('pending earlier', 'earlier');
  await f.send('held one', 'one');
  // Pre-upgrade notices have no internal flag. They must survive, outside the User queue.
  await f.core.send('core', text_message_content('older notice'), {
    sender_message_id: 'completed-background:core:earlier',
    sender_label: 'Background task completed',
    mode: 'queue',
  });
  await complete_background_run(f, 'first');
  expect(await f.send('held two', 'two')).toMatchObject({ queue_position: 3 });
  await complete_background_run(f, 'second');
  f.database.write((tx) => {
    tx.run("UPDATE messages SET queue_order=NULL WHERE message_id='earlier'");
    tx.run("UPDATE messages SET state='sending' WHERE message_id='one'");
  });
  await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  const restarted = setup({ restart_of: f.database, behavior: { barrier: 'notice' } });
  try {
    expect((await restarted.core.held_prompts('core')).map((row) => row.sender_message_id)).toEqual(
      ['one', 'two'],
    );
    // The apps read this one. Three notices wait in the queue too, and none of them shows.
    const shown = f.database.read((sql) =>
      read_conversation_state(sql, {
        conversation_id: 'core',
        is_running: false,
        steering_backends: [],
        now_ms: 0,
      }),
    )!;
    expect(shown.held_prompts.map((row) => row.sender_message_id)).toEqual(['one', 'two']);
    expect(shown.pending_messages.map((row) => row.sender_message_id)).toEqual(['earlier']);
    resume_recipient_deliveries(restarted.core);
    const child = await restarted.child;
    await child.wait_for_barrier('notice');
    try {
      // A completion during a native write must form a separate prompt.
      await complete_background_run(restarted, 'third');
      const texts = (await child.inspect()).delivered_text;
      expect(texts).toHaveLength(1);
      expect(texts[0]).toMatch(
        /pending earlier.*held one.*older notice.*run first.*run second.*held two/s,
      );
      expect(texts[0]).not.toContain('run third');
      expect(await restarted.core.held_prompts('core')).toEqual([]);
    } finally {
      await child.release('notice');
    }
    await vi.waitFor(() => expect(restarted.core.runtime_turn('core')).not.toBeNull());
    await child.finish();
    await vi.waitFor(
      async () => {
        const texts = (await child.inspect()).delivered_text;
        expect(texts).toHaveLength(2);
        expect(texts[1]).toContain('run third');
        expect(texts[1]).not.toMatch(/run first|run second/);
      },
      { timeout: 5000 },
    );
    await vi.waitFor(() =>
      expect(
        restarted.database.read((sql) =>
          sql.all("SELECT * FROM messages WHERE state IN ('waiting','sending')"),
        ),
      ).toEqual([]),
    );
    resume_recipient_deliveries(restarted.core);
    expect((await child.inspect()).delivered_text).toHaveLength(2);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: while the recipient's machine is away, sends refuse, a restart drops or reorders the
// held line, or a held steer jumps the queue. Gap: the machine tests prove one message each.
// Reuse the restart case's scripted process; only the machine policy is toggled.
test('an absent machine holds every mode in order through a restart and delivers on return', async () => {
  let away = true;
  const core = {
    execution_refusal: () => (away ? new PlannerError('validation', 'Waiting for VPS 1') : null),
  };
  const f = setup({ core });
  await f.start();
  const first_content = text_message_content('first queued');
  const first_options = {
    sender_label: 'Owner',
    sender_message_id: 'one',
    recovery_references: [{ interruption_id: 'interrupted' }],
  };
  expect(await f.core.send('core', first_content, first_options)).toBeInstanceOf(
    PromptDeliveryQueued,
  );
  for (const [text, id, mode] of [
    ['then steered', 'two', 'steer'],
    ['then sent now', 'three', 'send_now'],
  ] as const)
    expect(
      await f.core.send('core', text_message_content(text), {
        sender_label: 'Owner',
        sender_message_id: id,
        mode,
      }),
    ).toBeInstanceOf(PromptDeliveryQueued);
  expect(f.children).toHaveLength(0);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  const restarted = setup({ restart_of: f.database, core });
  try {
    resume_recipient_deliveries(restarted.core);
    await vi.waitFor(async () =>
      expect(
        (await restarted.core.held_prompts('core')).map((row) => row.sender_message_id),
      ).toEqual(['one', 'two', 'three']),
    );
    expect(await restarted.core.send('core', first_content, first_options)).toMatchObject({
      queue_position: 1,
    });
    expect(restarted.children).toHaveLength(0);
    away = false;
    // The machine's return wakes the conversation, as its lease does in production.
    restarted.core.schedule_drain(restarted.core.conversation_state('core')!);
    const child = await restarted.child;
    await vi.waitFor(async () =>
      expect((await child.inspect()).delivered_text.join('\n')).toMatch(
        /first queued[\s\S]*then steered[\s\S]*then sent now/,
      ),
    );
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// A replacement after local admission must never receive the old recipient's input.
test.each(['conversation', 'generation'] as const)(
  'a replaced recipient %s is refused before its prompt reaches a backend',
  async (replacement) => {
    const f = setup();
    await f.start();
    f.database.write((tx) =>
      tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [
        'manager_chief',
        'core',
      ]),
    );
    try {
      const fate = await f.core.send('core', text_message_content('old target'), {
        sender_label: 'Owner',
        sender_message_id: 'stale',
        recipient: { kind: 'chief', id: 'chief' },
        recording_receipt: {
          sender_id: '',
          submission_id: 'stale',
          admitted: () => {
            f.database.write((tx) => {
              if (replacement === 'conversation')
                tx.run('UPDATE agents SET conversation_id=? WHERE agent_key=?', [
                  'replacement',
                  'manager_chief',
                ]);
              else tx.run("INSERT INTO recipient_lifecycles VALUES('chief','chief',1,0)");
            });
          },
        },
      });
      expect(fate).toMatchObject({ refusal_reason: 'no_such_conversation' });
      expect(
        f.database.read((sql) =>
          sql.get<{ state: string }>('SELECT state FROM messages WHERE message_id=?', ['stale']),
        )?.state,
      ).toBe('refused');
      for (const child of f.children) expect((await child.inspect()).delivered_text).toEqual([]);
    } finally {
      await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
    }
  },
);

// A retained active turn can use the preparation that was durable when Home lost its reply.
test('a recovered pending attachment steer reuses preparation for its exact active turn', async () => {
  const f = setup();
  await f.start();
  await f.send('running');
  const child = await f.child;
  const token = f.core.conversation_state('core')!.running_turn!.token;
  const reference = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'core' };
  const prepare = vi.fn<NonNullable<BackendChild['prepare_steer_files']>>(
    async (_turn, _content, command_id) => ({ kind: 'ready', command_id: command_id! }),
  );
  Object.assign(child, {
    reference,
    supports_steer_file_preparation: () => true,
    prepare_steer_files: prepare,
  });
  const steer = vi
    .spyOn(child, 'steer')
    .mockResolvedValue(new BackendSteerAccepted({ composed_content_delivered: true }));
  try {
    const content = [
      ...text_message_content('resume this file'),
      new MessageFile({
        stored_file_id: 'kept-file',
        file_name: 'proof.txt',
        media_type: 'text/plain',
        byte_count: 4,
      }),
    ];
    await expect(
      f.core.send('core', content, {
        mode: 'steer',
        sender_label: 'Owner',
        sender_message_id: 'resume-files',
        recording_receipt: {
          sender_id: '',
          submission_id: 'resume-files',
          admitted: () => {
            throw new DOMException('Home stopped after acceptance', 'AbortError');
          },
        },
      }),
    ).rejects.toThrow('Home stopped after acceptance');
    f.database.write((tx) => {
      const command = {
        command_id: 'preparation',
        child: reference,
        turn: token,
        operation: 'prepare_steer_files',
        arguments: { kind: 'prepare_steer_files', stored_file_ids: ['kept-file'] },
      };
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms) VALUES('preparation','inc','read_model_list','core','child',?,?,'delivered',1)",
        [
          token.turn_number,
          JSON.stringify({
            command_sequence: 1,
            command_id: command.command_id,
            created_at_vps_ms: 1,
            child_command: command,
          }),
        ],
      );
      tx.run(
        "INSERT INTO message_commands SELECT 'preparation',message_order,attempt_id FROM messages WHERE message_id='resume-files'",
      );
    });
    resume_recipient_deliveries(f.core);
    await vi.waitFor(() => {
      expect(f.store.sender_message_outcome('core', 'resume-files')?.payload.kind).toBe('prompt');
    });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(token, content, 'preparation');
    expect(steer).toHaveBeenCalledExactlyOnceWith(
      token,
      content,
      expect.objectContaining({ prepared_files_command_id: 'preparation' }),
    );
  } finally {
    Reflect.deleteProperty(child, 'reference');
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Crash snapshots distinguish resumable work, known non-arrival, and a possible native effect.
// They reuse the same record and process fixture rather than create another host.
test.each(['pending', 'steer_refused', 'local_failure', 'mailbox_unattempted'] as const)(
  'restart reconciles the %s dispatch boundary without guessing',
  async (state) => {
    const f = setup();
    await f.start();
    await expect(
      f.core.send('core', text_message_content('surviving input'), {
        sender_label: 'Owner',
        sender_message_id: 'crash-boundary',
        mode: state === 'steer_refused' ? 'steer' : 'queue',
        recording_receipt: {
          sender_id: '',
          submission_id: 'crash-boundary',
          admitted: () => {
            if (state === 'local_failure') throw new Error('crash after commit');
            throw new DOMException('crash after commit', 'AbortError');
          },
        },
      }),
    ).rejects.toThrow('crash after commit');
    if (state === 'steer_refused' || state === 'mailbox_unattempted')
      f.database.write((tx) =>
        tx.run("UPDATE messages SET state='sending' WHERE message_id='crash-boundary'"),
      );
    if (state === 'steer_refused')
      f.database.write((tx) => {
        tx.run(
          "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms,outcome_json) VALUES('refused-steer','old','steer','core','child',1,'{}','finished',1,?)",
          [
            JSON.stringify({
              child_outcome: { disposition: 'succeeded', result: { kind: 'steer_refused' } },
            }),
          ],
        );
        tx.run(
          "INSERT INTO message_commands SELECT 'refused-steer',message_order,attempt_id FROM messages WHERE message_id='crash-boundary'",
        );
      });
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
    const restarted = setup({ restart_of: f.database });
    try {
      resume_recipient_deliveries(restarted.core);
      if (state === 'pending' || state === 'steer_refused' || state === 'mailbox_unattempted') {
        const child = await restarted.child;
        await vi.waitFor(async () =>
          expect((await child.inspect()).delivered_text).toEqual(['Role\n\nsurviving input']),
        );
      } else {
        expect(restarted.children).toHaveLength(0);
        await vi.waitFor(() =>
          expect(restarted.store.read_events_after('core', 0).map((row) => row.kind)).toEqual([
            'prompt_delivery_refused',
          ]),
        );
      }
      resume_recipient_deliveries(restarted.core);
      expect(restarted.children).toHaveLength(
        state === 'pending' || state === 'steer_refused' || state === 'mailbox_unattempted' ? 1 : 0,
      );
    } finally {
      await restarted.core.shutdown({ deadline: performance.now() / 1000 + 10 });
    }
  },
);

// A failed delivery commit must not leave a cleared recap without its obligation.
test('recap clearing and recipient custody commit or roll back together', async () => {
  const { request_recap } = await import('../message_delivery/recap_request.ts');
  const { update_chief_recap, read_chief_settings } = await import('../worker_settings/service.ts');
  const { OWNER } = await import('../core/contracts.ts');
  const { buildClock } = await import('../core/clock.ts');
  const { loadConfig } = await import('../core/config.ts');
  const f = setup();
  await f.start();
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', ['manager_chief', 'core']),
  );
  update_chief_recap(f.database, { recap: 'Keep this recap' }, 1);
  const clock = buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }));
  const target = { kind: 'chief' as const, id: 'chief' };
  f.database.write((tx) =>
    tx.run(
      "CREATE TRIGGER reject_recap AFTER UPDATE OF recap ON managers WHEN NEW.recap='' BEGIN SELECT RAISE(ABORT,'commit failed'); END",
    ),
  );
  try {
    await expect(
      request_recap(f.core, f.database, clock, { principal: OWNER, conversationId: null }, target),
    ).rejects.toThrow('commit failed');
    f.database.write((tx) => tx.run('DROP TRIGGER IF EXISTS reject_recap'));
    expect(f.database.read((sql) => read_chief_settings(sql)).recap).toBe('Keep this recap');
    expect(f.database.read((sql) => sql.all('SELECT * FROM messages'))).toEqual([]);
    const admitted = await request_recap(
      f.core,
      f.database,
      clock,
      { principal: OWNER, conversationId: null },
      target,
    );
    expect(admitted.conversation_id).toBe('core');
    expect(f.database.read((sql) => read_chief_settings(sql)).recap).toBe('');
    expect(f.database.read((sql) => sql.all('SELECT * FROM messages'))).toHaveLength(1);
  } finally {
    f.database.write((tx) => tx.run('DROP TRIGGER IF EXISTS reject_recap'));
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// The source can finish at acceptance. Shutdown must still own the service's local tail.
test('shutdown retains the admitted delivery and its original conversation link', async () => {
  const { send_message } = await import('../message_delivery/service.ts');
  const { configure_conversation_start, read_agent_conversation } =
    await import('../runtime/conversation_start.ts');
  const { OWNER } = await import('../core/contracts.ts');
  const { buildClock } = await import('../core/clock.ts');
  const { loadConfig } = await import('../core/config.ts');
  const { Deferred } = await import('../core/deferred.ts');
  const f = setup({ behavior: { barrier: 'shutdown-receipt' } });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: f.database_path,
  });
  const accepted = new Deferred<void>();
  const delivery = send_message(
    f.core,
    f.database,
    buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' })),
    { principal: OWNER, conversationId: null },
    { kind: 'chief', id: 'chief' },
    'retained input',
    'queue',
    {
      created_conversation_id: 'new-chief',
      sender_message_id: 'shutdown-message',
      recording_receipt: {
        sender_id: '',
        submission_id: 'shutdown-message',
        admitted: () => accepted.resolve(),
      },
    },
  ).catch((error) => error);
  await accepted.promise;
  const child = await f.child;
  await child.wait_for_barrier('shutdown-receipt');
  await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  expect((await delivery).name).toBe('AbortError');
  expect(read_agent_conversation(f.database, 'manager_chief')).toBe('new-chief');
  await f.core.settled();
});

test('an obsolete command cannot deliver or replace a newer attempt', async () => {
  const f = setup();
  await f.start();
  await f.send('running');
  await f.send('held', 'held');
  try {
    const message = f.database.read((sql) =>
      decode_message(sql, 'core', message_row(sql, 'core', 'held')!.payload!),
    );
    const current = (command: string) =>
      f.database.read((sql) => message_command_is_current(sql, command));
    await with_message_attempts(message_attempts(f.database, 'core', [message]), async () =>
      f.database.write((tx) => {
        tx.run(
          "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,command_json,state,created_at_ms) VALUES('waiting-start','old','start','core','child','{}','waiting',1)",
        );
        link_message_command(tx, 'waiting-start', 'start');
        tx.run(
          "INSERT INTO messages(message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) SELECT 'suppressed',recipient_kind,recipient_id,conversation_id,target,payload,'discarded','suppressed' FROM messages WHERE message_id='held'",
        );
        tx.run(
          "INSERT INTO message_commands SELECT 'waiting-start',message_order,'suppressed' FROM messages WHERE message_id='suppressed'",
        );
      }),
    );
    const [dispatch] = begin_message_attempt(f.database, 'core', [message]);
    await with_message_attempts([dispatch], async () =>
      f.database.write((tx) => {
        tx.run(
          "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms) VALUES('old-attempt','old','write_prompt','core','child',2,'{}','waiting',1)",
        );
        link_message_command(tx, 'old-attempt', 'write_prompt');
      }),
    );
    expect([current('old-attempt'), current('waiting-start')]).toEqual([true, true]);
    // A recovery of the old try waits for the lock while the new try begins.
    f.database.write((tx) =>
      tx.run(
        "UPDATE executor_commands SET state='finished',outcome_json=? WHERE command_id='old-attempt'",
        [JSON.stringify({ child_outcome: { disposition: 'uncertain', result: {} } })],
      ),
    );
    const release = await f.core.conversation_state('core')!.lock.acquire();
    const late = reconcile_recipient_message(f.core, 'core', 'held');
    f.database.write((tx) => queue_message(tx, 'core', message));
    expect([current('old-attempt'), current('waiting-start')]).toEqual([false, false]);
    const [next] = begin_message_attempt(f.database, 'core', [message]);
    release();
    await late;
    expect(f.database.read((sql) => message_row(sql, 'core', 'held'))).toMatchObject({
      state: 'sending',
      attempt_id: next.attempt_id,
    });
    expect(next.attempt_id).not.toBe(dispatch.attempt_id);
    expect([current('old-attempt'), current('waiting-start')]).toEqual([false, false]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: the words of an old message go although nothing else holds them, or while a machine can
// still take it, or a repeated send is new again after its row went.
test('an old settled message drops only words that the chat has, and keeps its answer', () => {
  const database = fixture();
  const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
  database.write((tx) => {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('core','codex','garden','full',9,'[]',1)`);
    for (const [index, [id, state, sender, chat, command]] of [
      ['said', 'delivered', 'owner', 'said', 'finished'],
      ['notice', 'delivered', null, 'notice', 'finished'],
      ['other words', 'refused', 'owner', 'something else', 'finished'],
      ['open command', 'refused', 'owner', 'open command', 'waiting'],
      ['unknown', 'uncertain', 'owner', 'unknown', 'finished'],
    ].entries()) {
      tx.run(
        "INSERT INTO messages(message_order,message_id,recipient_kind,recipient_id,sender_kind,sender_id,conversation_id,target,payload,state,attempt_id,settled_at,outcome) VALUES(?,?,'conversation','core',?,?,'core','{}',?,?,'a',?,'{}')",
        [index + 1, id, sender, sender, JSON.stringify({ text: id }), state, old],
      );
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('core',?,'prompt',?,1)",
        [index + 1, JSON.stringify({ text: chat, sender_message_id: id })],
      );
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,turn_number,command_json,state,created_at_ms) VALUES(?,'old','write_prompt','core','child',1,'{}',?,1)",
        [id, command],
      );
      tx.run("INSERT INTO message_commands VALUES(?,?,'a')", [id, index + 1]);
    }
    drop_settled_words(tx);
  });
  expect(
    database.read((sql) =>
      sql.all(
        'SELECT message_id AS id,state,payload IS NOT NULL AS words,(SELECT COUNT(*) FROM message_commands c WHERE c.message_order=m.message_order) AS commands FROM messages m ORDER BY 1',
      ),
    ),
  ).toEqual([
    { id: 'open command', state: 'refused', words: 1, commands: 1 },
    { id: 'other words', state: 'refused', words: 1, commands: 1 },
    { id: 'said', state: 'delivered', words: 0, commands: 0 },
    { id: 'unknown', state: 'uncertain', words: 1, commands: 1 },
  ]);
});

/** One owner composer send through the owner-send door, as the Chief's route makes it. */
function owner_sender(
  f: ReturnType<typeof setup>,
  clock: Clock,
  target: { kind: 'chief'; id: string },
) {
  return (
    id: string,
    options: {
      owner_read_through_sequence?: number;
      owner_finished_sequences?: number[];
      reconciles_sequence?: number;
      device_id?: string;
      after_admission?: () => void;
    } = {},
  ) =>
    run_owner_send(
      f.database,
      f.core,
      OWNER,
      target,
      {
        conversation_id: options.owner_finished_sequences ? 'core' : null,
        owner_read_through_sequence: options.owner_read_through_sequence ?? null,
        owner_finished_sequences: options.owner_finished_sequences,
        backend_key: null,
        model: null,
        reasoning_effort: null,
        content: [{ piece: 'text', text: id }],
        sender_label: 'You',
        mode: 'queue',
        sender_message_id: id,
        sent_at_unix_milliseconds: null,
        reconciles_sequence: options.reconciles_sequence ?? null,
        ...(options.device_id && { notification_name: 'The Boss' }),
        provided_fields: new Set(),
      },
      async (body, recording_receipt) => {
        const delivered = await send_message(
          f.core,
          f.database,
          clock,
          { principal: OWNER, conversationId: null },
          target,
          text_message_content(id),
          body.mode,
          {
            conversation_id: body.conversation_id,
            created_conversation_id: 'new-chief',
            owner_read_through_sequence: body.owner_read_through_sequence,
            sender_message_id: id,
            recording_receipt:
              recording_receipt && options.after_admission
                ? {
                    ...recording_receipt,
                    admitted: () => {
                      recording_receipt.admitted?.();
                      options.after_admission!();
                    },
                  }
                : recording_receipt,
          },
        );
        return {
          conversation_id: delivered.conversation_id,
          ...delivery_fate_json(delivered.fate),
        };
      },
      options.device_id ? { kind: 'ios', device_id: options.device_id, version: '1' } : null,
    );
}

// Risk: an owner send waits for native delivery, so a slow launch holds its sender, the next
// owner send to the same target, and a repeat of a lost answer. Gap: the owner routes had no
// test with native delivery held. This reuses the scripted core, and the first message
// creates the Chief's conversation, as the incident's launch did. The queue takes the second
// message after its answer, so the view stream must say so: a reader has no other cue.
test('an owner send answers at acceptance and its outcome settles from stored rows', async () => {
  const { ConversationViewLiveOutput } = await import('../conversation/views/live_output.ts');
  const views = new ConversationViewLiveOutput();
  const f = setup({
    behavior: { barrier: 'native' },
    core: { publish_frame: (id, frame) => views.publish_frame(id, frame) },
  });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: f.database_path,
  });
  const clock = buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }));
  const target = { kind: 'chief' as const, id: 'chief' };
  const owner_send = owner_sender(f, clock, target);
  const stored_answer = (id: string) =>
    f.database.read(
      (sql) =>
        sql.get<{ outcome: string | null }>('SELECT outcome FROM messages WHERE message_id=?', [id])
          ?.outcome,
    );
  const outcome = (id: string) => owner_send_outcome(f.database, target, id);
  const accepted = (id: string) => ({
    conversation_id: 'new-chief',
    fate: 'accepted',
    message_id: id,
  });
  expect(await owner_send('first')).toEqual(accepted('first'));
  const child = await f.child;
  await child.wait_for_barrier('native');
  try {
    expect(stored_answer('first')).toBeNull();
    expect(outcome('first')).toMatchObject({ conversation_id: 'new-chief', outcome: 'pending' });
    expect(await owner_send('first')).toEqual(accepted('first'));
    const view = views.subscribe('new-chief', 'focus', { transcript: true, turn_key: null });
    const waiting = views.status('new-chief')[2];
    expect(await owner_send('second')).toEqual(accepted('second'));
    // One wake for its admission, and one for the hold decided after the answer.
    await vi.waitFor(() => expect(views.status('new-chief')[2]).toBe(waiting + 2));
    expect(await view.next_wake(0)).toBe(true);
    view.close();
    expect(stored_answer('second')).toBeNull();
    expect(outcome('second')).toMatchObject({ outcome: 'pending' });
    // A replaced recipient refuses the held message when its turn comes.
    f.database.write((tx) =>
      tx.run("UPDATE agents SET conversation_id='replacement' WHERE agent_key='manager_chief'"),
    );
    await child.release('native');
    await vi.waitFor(() =>
      expect(outcome('first')).toEqual({
        message_id: 'first',
        conversation_id: 'new-chief',
        outcome: 'delivered',
        refusal_reason: null,
        refusal_code: null,
        reason: null,
        conversation_removed: false,
      }),
    );
    await vi.waitFor(() =>
      expect(stored_answer('first')).toBe(JSON.stringify({ fate: 'started' })),
    );
    await child.finish();
    await vi.waitFor(() =>
      expect(outcome('second')).toMatchObject({
        outcome: 'refused',
        refusal_reason: 'no_such_conversation',
      }),
    );
    expect(
      f.store
        .read_events_after('new-chief', 0)
        .filter((row) => row.kind === 'prompt')
        .map((row) => (row.payload as { sender_message_id?: string }).sender_message_id),
    ).toEqual(['first']);
    expect((await child.inspect()).delivered_text).toHaveLength(1);
  } finally {
    await child.release('native');
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: home removes the conversation of a first message that no agent took. A second quick message
// waits there, and it was dropped without a word. Gap: no test had a second message in it.
test('two quick first messages without an agent are both refused with the reason', async () => {
  const { Deferred } = await import('../core/deferred.ts');
  const f = setup();
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: f.database_path,
  });
  const reason = 'Codex is not installed on this machine. Install it in Settings, Backends.';
  const starting = new Deferred<void>();
  vi.spyOn(ScriptedChild.prototype, 'start').mockImplementation(async () => {
    await starting.promise;
    throw new AgentNotInstalled(reason, 'no_agent_installed');
  });
  const target = { kind: 'chief' as const, id: 'chief' };
  const clock = buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }));
  const owner_send = owner_sender(f, clock, target);
  try {
    for (const id of ['first', 'second'])
      expect(await owner_send(id)).toMatchObject({ fate: 'accepted' });
    starting.resolve();
    for (const id of ['first', 'second'])
      await vi.waitFor(() =>
        expect(owner_send_outcome(f.database, target, id)).toMatchObject({
          outcome: 'refused',
          refusal_reason: 'backend_did_not_start',
          refusal_code: 'no_agent_installed',
          reason,
          conversation_removed: true,
        }),
      );
  } finally {
    starting.resolve();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: a steer that arrives while its recipient starts waits for the start without a held
// prompt, so a reader shows nothing for an accepted message. Gap: the conversation read listed
// only held prompts. This reuses the scripted core, held at its first native prompt.
test('an accepted steer is listed as pending until its prompt row lands', async () => {
  const { Deferred } = await import('../core/deferred.ts');
  const f = setup({ behavior: { barrier: 'native' } });
  await f.start();
  const first = f.send('first', 'first');
  const child = await f.child;
  await child.wait_for_barrier('native');
  const pending = async () => {
    return f.database.read((sql) => accepted_unplaced_messages(sql, 'core'));
  };
  try {
    const accepted = new Deferred<void>();
    const steer = f.core.send('core', text_message_content('steer words'), {
      sender_label: 'Chief',
      sender: { kind: 'chief', id: 'chief' },
      sender_message_id: 'steer',
      mode: 'steer',
      recording_receipt: {
        sender_id: '',
        submission_id: 'steer',
        admitted: () => accepted.resolve(),
      },
    });
    await accepted.promise;
    // The first message is on its way to the agent, so it is listed too until its row lands.
    expect(await pending()).toEqual([
      expect.objectContaining({ sender_message_id: 'first', requested_mode: 'queue' }),
      {
        sender_message_id: 'steer',
        requested_mode: 'steer',
        sender_label: 'Chief',
        sender: { kind: 'chief', id: 'chief' },
        recipient: null,
        sent_at_unix_milliseconds: null,
        text: 'steer words',
      },
    ]);
    await child.release('native');
    await Promise.all([first, steer]);
    await vi.waitFor(async () => expect(await pending()).toEqual([]));
    expect(
      f.store
        .read_events_after('core', 0)
        .filter((row) => row.kind === 'prompt')
        .map((row) => {
          const payload = row.payload as { sender_message_id?: string; mode?: string };
          return [payload.sender_message_id, payload.mode];
        }),
    ).toContainEqual(['steer', 'steer']);
  } finally {
    await child.release('native');
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: a message that the agent takes from the queue is in no list until its dispatch starts,
// which a cold start delays, so every reader drops it. A held delivery that settled without a
// prompt must not come back. Gap: the test above covers messages that never waited in the queue.
// The model check runs between the two moments. Reuses the scripted core.
test('a message taken from the queue stays listed until it settles', async () => {
  const listed = () =>
    f.database.read((sql) =>
      accepted_unplaced_messages(sql, 'core').map((message) => message.sender_message_id),
    );
  const taken: unknown[][] = [];
  let refusal: string | null = null;
  const f = setup({
    core: {
      delivery_model_refusal: () => {
        taken.push(listed());
        return refusal;
      },
    },
    record: {
      pre_dispatch_validate: (_tx, sender_message_id) =>
        new PromptDispatchDecision({
          sender_message_id,
          suppression_reason: sender_message_id === 'suppressed' ? 'not wanted' : null,
        }),
    },
  });
  await f.start();
  const outcome = (id: string) => f.store.sender_message_outcome('core', id)?.payload.kind;
  try {
    await f.send('first', 'first');
    const child = await f.child;
    await f.send('removed', 'removed');
    const [removed] = await f.core.held_prompts('core');
    await f.core.discard_held_prompt('core', removed.held_prompt_id);
    expect(listed()).toEqual([]);
    await f.send('second', 'second');
    await f.send('suppressed', 'suppressed');
    expect(listed()).toEqual([]);
    await child.finish();
    await vi.waitFor(() => expect(outcome('second')).toBe('prompt'));
    expect(taken.at(-1)).toEqual(['second', 'suppressed']);
    expect(outcome('suppressed')).toBe('prompt_discarded');
    expect(listed()).toEqual([]);
    await f.send('refused', 'refused');
    refusal = 'The model left.';
    await child.finish();
    await vi.waitFor(() => expect(outcome('refused')).toBe('prompt_delivery_refused'));
    expect(taken.at(-1)).toEqual(['refused']);
    expect(listed()).toEqual([]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: an owner reply answered at acceptance no longer marks what the owner read when its row
// lands, or marks it on a refusal that comes later. Gap: the earlier owner test names no read
// boundary. Reuse the scripted core with a Chief conversation that already has rows.
// Risk: a closed iPhone hears nothing of a late refusal, or another device hears of it. The end of
// this case sends the push of a reply that came from a notification.
test('owner read-through applies when an accepted reply lands or is refused later', async () => {
  const f = setup();
  await f.start();
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: f.database_path,
  });
  f.database.write((tx) =>
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','core')"),
  );
  const target = { kind: 'chief' as const, id: 'chief' };
  const clock = buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }));
  const owner_send = owner_sender(f, clock, target);
  f.database.write((tx) => {
    for (const [device_token, client_device_id] of [
      ['aa', 'sender-phone'],
      ['bb', 'other-phone'],
    ] as const)
      register_device(tx, {
        device_token,
        client_device_id,
        bundle_id: 'invalid.panels',
        environment: 'development',
        now: 1,
      });
  });
  const read_through = () => f.store.read_conversation('core')!.owner_read_through_sequence;
  const latest = () => f.store.read_conversation('core')!.latest_sequence;
  const settled = (id: string, outcome: string) =>
    vi.waitFor(() => expect(owner_send_outcome(f.database, target, id)).toMatchObject({ outcome }));
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await f.send('earlier', 'earlier');
    const child = await f.child;
    await child.finish();
    await vi.waitFor(async () => expect(await f.core.is_running('core')).toBe(false));
    const boundary = latest();
    expect(read_through()).toBeLessThan(boundary);
    expect(await owner_send('reply', { owner_read_through_sequence: boundary })).toMatchObject({
      fate: 'accepted',
    });
    await settled('reply', 'delivered');
    expect(read_through()).toBe(boundary);
    await child.finish();
    await vi.waitFor(async () => expect(await f.core.is_running('core')).toBe(false));
    // Without a named boundary, the reply acknowledges what was there when it was sent,
    // even when the conversation refuses it after the answer.
    const later = latest();
    expect(later).toBeGreaterThan(boundary);
    expect(
      await owner_send('refused-reply', {
        device_id: 'sender-phone',
        after_admission: () =>
          f.database.write((tx) =>
            tx.run(
              "UPDATE agents SET conversation_id='replacement' WHERE agent_key='manager_chief'",
            ),
          ),
      }),
    ).toMatchObject({ fate: 'accepted' });
    await settled('refused-reply', 'refused');
    expect(read_through()).toBe(later);
    const has_push = () =>
      owner_send_outcome(f.database, target, 'refused-reply')!.refusal_has_push;
    expect(has_push()).toBe(true);
    f.database.write((tx) => initialize_notifications(tx, 1));
    const sent: PendingAPNsDelivery[] = [];
    const loop = new NotificationLoop({
      database: f.database,
      clock,
      canonical_origin: 'https://x.invalid',
      adapter: { send: async () => ({ delivered: true }) },
      apns_adapter: {
        reaches: () => true,
        send: async (push) => {
          sent.push(push);
          return { delivered: false, retryable: true };
        },
        send_live_activity: async () => ({ delivered: false }),
        close: () => {},
      },
    });
    await loop.poll_once();
    const refusals = sent.filter((push) => push.intent.title === 'Reply not delivered');
    expect(refusals.map((push) => push.device.device_token)).toEqual(['aa']);
    expect(
      JSON.parse(notification_payload(refusals[0]!.intent, 'https://x.invalid', null).toString()),
    ).toEqual({
      aps: {
        alert: { title: 'Reply not delivered', body: 'The Boss' },
        sound: 'default',
        'thread-id': 'reply-failed-refused-reply',
      },
      server_url: 'https://x.invalid',
      route: '/#/agents/chief-of-staff',
      failed_reply_conversation: 'core',
    });
    // Apple did not take it, so the next pass tries again, until a resend names the refused row.
    sent.length = 0;
    await loop.poll_once();
    expect(sent.some((push) => push.intent.tag === 'reply-failed-refused-reply')).toBe(true);
    const refused_row = f.store
      .read_events_after('core', 0)
      .find((row) => row.kind === 'prompt_delivery_refused')!;
    f.database.write((tx) =>
      tx.run("UPDATE agents SET conversation_id='core' WHERE agent_key='manager_chief'"),
    );
    await owner_send('resent', { reconciles_sequence: refused_row.sequence });
    sent.length = 0;
    await loop.poll_once();
    expect(sent.filter((push) => push.intent.title === 'Reply not delivered')).toEqual([]);
    expect(has_push()).toBeUndefined();
    // Risk: the screen that sent a reply is gone when the home takes it, and the answered message
    // waits again. The older message still waits, also after the reply lands.
    const [older, newer, newest] = f.store
      .append_events(
        'core',
        ['Older', 'Newer', 'Newest'].map(
          (text) =>
            new MessageToOwnerEventPayload({
              content: text_message_content(text),
              sender_label: 'The Boss',
              sender: target,
              recipient: OWNER,
              sender_message_id: text,
            }),
        ),
      )
      .map(({ sequence }) => sequence);
    const waits = () =>
      f.database
        .read((sql) => read_unread_messages(sql, { conversation_id: 'core' }))!
        .messages.map(({ sequence }) => sequence);
    expect(waits()).toEqual([older, newer, newest]);
    await owner_send('to the newer', {
      owner_read_through_sequence: 0,
      owner_finished_sequences: [newer!],
    });
    expect(waits()).toEqual([older, newest]);
    // Risk: a button on a page, or a message from the command line, answers no message, and it still
    // ends every waiting one. The final page of Review names another agent as the target.
    await child.finish();
    await settled('to the newer', 'delivered');
    app = await createApp(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }), {
      database: f.database,
      clock,
      conversationSystem: f.core,
      areas: [
        { prefix: '/api', routes: button_routes },
        { prefix: '/api', routes: message_routes },
      ],
    });
    const manager = f.database.write((tx) => {
      tx.run(
        "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-manager','high')",
      );
      return create_manager(tx, { title: 'Garden', project_id: null, clock });
    });
    const tell = { name: 'tell', label: 'Sum up', do: { kind: 'send_message', text: 'Sum up.' } };
    const blocks = [{ type: 'buttons', id: 'go', actions: [tell] }];
    const own = { kind: 'headroom.page', version: 1, title: 'Garden', summary: '', blocks };
    const final = { file: '', message_to: [], actions: [{ ...tell, to: manager.id }], charts: [] };
    f.database.write((tx) => {
      tx.run("UPDATE managers SET page=? WHERE id='chief'", [JSON.stringify(own)]);
      tx.run('INSERT INTO review_final_page VALUES(1,?)', [JSON.stringify(final)]);
    });
    const sends = [
      ['own', '/api/managers/chief/buttons/tell/press', { press_id: 'own' }],
      ['final', '/api/managers/chief/review-page/buttons/tell/press', { press_id: 'final' }],
      [
        'command',
        '/api/messages/send',
        {
          target: { kind: 'manager', id: manager.id },
          message: 'Go.',
          message_id: 'command',
          mode: 'steer',
        },
      ],
    ] as const;
    const still_waits: Record<string, number[]> = {};
    for (const [id, url, payload] of sends) {
      if (id === 'final')
        f.database.write((tx) => {
          tx.run("UPDATE agents SET conversation_id=NULL WHERE agent_key='manager_chief'");
          tx.run(
            "INSERT INTO agents(agent_key,conversation_id) VALUES(?,'core') ON CONFLICT(agent_key) DO UPDATE SET conversation_id='core'",
            [manager.manager_agent_key],
          );
        });
      const answer = await app.inject({ method: 'POST', url, payload });
      expect(answer.statusCode, answer.body).toBe(200);
      await vi.waitFor(() =>
        expect(
          f.store
            .read_events_after('core', 0)
            .some((row) => row.kind === 'prompt' && JSON.stringify(row).includes(`"${id}"`)),
        ).toBe(true),
      );
      still_waits[id] = waits();
    }
    expect(still_waits).toEqual({
      own: [older, newest],
      final: [older, newest],
      command: [older, newest],
    });
  } finally {
    await app?.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: a phone or browser send to the Chief fails on its backend, or starts on a choice the
// owner did not make. Gap: the pure table proves the rule, not the Chief door that applies it
// against the saved choice first and the running conversation after. Reuses the scripted core.
test('the Chief door makes each app body whole against what runs', async () => {
  const { read_chief_settings, write_chief_launch_defaults } =
    await import('../worker_settings/service.ts');
  const { read_conversation_run_choice } =
    await import('../conversation/record/data/run_choice.ts');
  const f = setup({ binds_session_cursor: true });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: f.database_path,
  });
  const saved = f.database.read((sql) => read_chief_settings(sql).launch_defaults);
  const clock = buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }));
  const send = (
    id: string,
    named: NonNullable<Parameters<typeof send_message>[7]>['named_choice'],
    principal: Principal = OWNER,
  ) =>
    send_message(
      f.core,
      f.database,
      clock,
      { principal, conversationId: null },
      { kind: 'chief', id: 'chief' },
      id,
      'queue',
      { created_conversation_id: 'chief-conversation', sender_message_id: id, named_choice: named },
    );
  try {
    // The web, when the picked backend has no model to offer: refused before anything starts.
    await expect(send('backend only', { backend_key: 'claude' as never })).rejects.toThrow(
      'a choice of another backend has to name its model',
    );
    const work = f.database.write((tx) =>
      add_account(tx, { program: saved.employee_backend, name: 'Work', now: 0 }),
    );
    const machine = f.database.read((sql) => agent_machine_id(sql, { kind: 'chief' }));
    const same = {
      backend_key: saved.employee_backend as never,
      model: saved.employee_launch_model,
      reasoning_effort: saved.employee_launch_reasoning_effort,
    };
    f.database.write((tx) =>
      write_chief_launch_defaults(tx, { ...saved, employee_account_id: work.account_id }),
    );
    const start_account = async (named: Parameters<typeof send>[1]) => {
      const starts = vi.spyOn(f.core, 'start_conversation');
      starts.mockRejectedValueOnce(new Error('stopped before the start'));
      await expect(send('to the cloud', named)).rejects.toThrow('stopped before the start');
      const [[request]] = starts.mock.calls;
      starts.mockRestore();
      return request.account_id;
    };
    // An older iPhone can change programs on its first message without an account field.
    expect(await start_account({ backend_key: 'claude' as never, model: 'next-model' })).toBe(
      'claude',
    );
    // On another machine a changed model keeps the account.
    expect(await start_account({ ...same, model: 'next-model' })).toBe(work.account_id);
    // The Boss is now on a cloud computer, where that account cannot run.
    f.database.write((tx) => mark(tx, machine));
    // The iPhone must name another account to change it, even on a different machine.
    expect(await start_account({})).toBe(work.account_id);
    expect(await start_account(same)).toBe(work.account_id);
    expect(await start_account({ ...same, model: 'next-model' })).toBe(work.account_id);
    expect(await start_account({ ...same, account_id: saved.employee_backend })).toBe(
      saved.employee_backend,
    );
    f.database.write((tx) => write_chief_launch_defaults(tx, saved));

    // The iPhone names the whole saved choice on the message that starts the conversation.
    await send('iphone start', same);
    const started = () =>
      f.database.read((sql) => read_conversation_run_choice(sql, 'chief-conversation'));
    expect(started()).toEqual({
      backend_key: saved.employee_backend,
      account_id: saved.employee_backend,
      model: saved.employee_launch_model,
      reasoning_effort: saved.employee_launch_reasoning_effort,
    });
    const child = await f.child;
    await child.finish();
    await f.core.wait_until_quiescent();
    // On the running conversation the iPhone sends only the effort it changed. A return to the
    // model default needs a fresh child, so the second child takes it.
    await send('iphone effort', { reasoning_effort: null });
    expect(f.children).toHaveLength(2);
    await f.children[1].finish();
    await f.core.wait_until_quiescent();
    expect(started()).toEqual({
      backend_key: saved.employee_backend,
      account_id: saved.employee_backend,
      model: saved.employee_launch_model,
      reasoning_effort: null,
    });
    // A queued account choice must not steer the first login or start a new conversation.
    f.database.write((tx) => {
      tx.run('DELETE FROM agent_sign_in_machines WHERE machine_id=?', [machine]);
      tx.run(
        "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true'),'$.account_switch',json('true')) WHERE machine_id=?",
        [machine],
      );
    });
    const change = { account_id: work.account_id };
    await expect(send('missing sign-in', change)).rejects.toThrow('not signed in');
    const sign_in = (account: string) =>
      f.database.write((tx) =>
        seed_card(
          tx,
          machine,
          saved.employee_backend,
          { installed: true, identity: { status: 'authenticated' }, available_models: [] },
          new Date(),
          account,
        ),
      );
    sign_in(work.account_id);
    const cursor = f.store.read_conversation('chief-conversation')!.vendor_session_cursor;
    await send('finish here', {});
    await send('continue here', change);
    expect(started()?.account_id).toBe(saved.employee_backend);
    await f.children[1].finish();
    await f.core.wait_until_quiescent();
    expect(started()?.account_id).toBe(work.account_id);
    const resumed = await f.children[2].inspect();
    expect(resumed.calls.find((call) => call.command === 'start')?.arguments).toMatchObject({
      vendor_session_cursor: cursor,
      resolved_start: { account_id: work.account_id, previous_account_id: saved.employee_backend },
    });
    expect(resumed.delivered_text).toEqual(['continue here']);
    await f.children[2].finish();
    await f.core.wait_until_quiescent();
    sign_in(saved.employee_backend);
    const gardener = f.database.write((tx) => {
      tx.run(
        "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-manager','high')",
      );
      return create_manager(tx, { title: 'Garden', project_id: null, clock });
    });
    const home = { account_id: saved.employee_backend };
    await expect(send('a Manager', home, { kind: 'manager', id: gardener.id })).rejects.toThrow(
      'keeps its account',
    );
    await send('back', home, CHIEF);
    expect(started()?.account_id).toBe(saved.employee_backend);
    await send('waiting for Work', change);
    f.database.write((tx) =>
      tx.run('UPDATE agent_accounts SET removed_at=1 WHERE account_id=?', [work.account_id]),
    );
    await f.children[3].finish();
    await f.core.wait_until_quiescent();
    expect(
      f.store.sender_message_outcome('chief-conversation', 'waiting for Work')?.payload,
    ).toMatchObject({
      kind: 'prompt_delivery_refused',
      refusal_detail: expect.stringContaining('was removed'),
      content: [{ text: 'waiting for Work' }],
    });
    expect(started()?.account_id).toBe(saved.employee_backend);
    await expect(send('removed', change)).rejects.toThrow('was removed');
    expect(f.database.read((sql) => read_chief_settings(sql).launch_defaults)).toEqual(saved);
    // A program change needs a new session, even on the way back. Account-only changes resume.
    const another = { backend_key: 'claude' as never, account_id: 'claude', model: 'other' };
    await expect(send('unavailable program', another)).rejects.toThrow('not signed in');
    f.database.write((tx) =>
      seed_card(
        tx,
        machine,
        another.backend_key,
        { installed: true, identity: { status: 'authenticated' }, available_models: [] },
        new Date(),
        another.account_id,
      ),
    );
    const user = (text: string) =>
      new PromptEventPayload({
        sender: OWNER,
        mode: 'queue',
        sender_label: 'User',
        content: text_message_content(text),
      });
    f.store.append_events('chief-conversation', [
      user('Use the blue draft for Friday.'),
      new ToolCallStartedEventPayload({
        title: 'Count rows',
        tool_call_id: 'count',
        tool_kind: 'execute',
        detail: 'private tool input',
      }),
      new ToolCallFinishedEventPayload({
        tool_call_id: 'count',
        tool_call_status: 'completed',
        detail: 'Checked an archive row. '.repeat(400) + '27 rows',
      }),
      user('Correction: use the green draft instead.'),
      user('Decision: keep all columns.'),
      ...Array.from(
        { length: 80 },
        () =>
          new AgentMessageEventPayload({
            content: text_message_content('Long reply. '.repeat(100)),
          }),
      ),
      new AgentMessageEventPayload({
        content: [
          ...text_message_content('Introduction finished. Appendix half written.'),
          new MessageFile({
            file_name: 'Draft.csv',
            media_type: 'text/csv',
            stored_file_id: 'draft',
            byte_count: 123,
          }),
        ],
      }),
    ]);
    await send('stay until finished', {});
    await send('continue the report', another);
    expect(started()?.backend_key).toBe(saved.employee_backend);
    await f.children.at(-1)!.finish();
    await f.core.wait_until_quiescent();
    expect(started()).toMatchObject(another);
    const fresh = await f.children.at(-1)!.inspect();
    expect(fresh.calls.find((call) => call.command === 'start')?.arguments).toMatchObject({
      vendor_session_cursor: null,
    });
    const context = fresh.delivered_text.join('');
    expect(context).toContain('stay until finished');
    expect(context).toContain('Use the blue draft for Friday.');
    expect(context).toContain('Correction: use the green draft instead.');
    expect(context).toContain('Decision: keep all columns.');
    expect(context).toContain('Appendix half written.');
    expect(context).toContain(
      'Draft.csv](/api/conversation/conversations/chief-conversation/files/draft)',
    );
    expect(context).toContain('27 rows');
    expect(context).not.toContain('zstd');
    expect(context).not.toContain('private tool input');
    expect(context).toContain('staff api GET');
    expect(context.length).toBeLessThan(68000);
    expect(fresh.delivered_text.join('')).toContain('continue the report');
    const second = f.database.write((tx) =>
      add_account(tx, { program: another.backend_key, name: 'Second', now: 1 }),
    );
    f.database.write((tx) =>
      seed_card(
        tx,
        machine,
        another.backend_key,
        { installed: true, identity: { status: 'authenticated' }, available_models: [] },
        new Date(),
        second.account_id,
      ),
    );
    await f.children.at(-1)!.finish();
    await f.core.wait_until_quiescent();
    await send('check the final section', { account_id: second.account_id });
    await f.children.at(-1)!.finish({ ending: 'failed', account_history_refused: true });
    await f.core.wait_until_quiescent();
    const fallback = await f.children.at(-1)!.inspect();
    expect(fallback.calls.find((call) => call.command === 'start')?.arguments).toMatchObject({
      vendor_session_cursor: null,
    });
    expect(fallback.delivered_text.join('')).toContain('check the final section');
    expect(started()?.account_id).toBe(second.account_id);
    await f.children.at(-1)!.finish();
    await f.core.wait_until_quiescent();
    await send('return to the report', { ...same, account_id: saved.employee_backend });
    expect(started()?.backend_key).toBe(saved.employee_backend);
    const back = await f.children.at(-1)!.inspect();
    expect(back.delivered_text.join('')).toContain('continue the report');
    expect(back.calls.find((call) => call.command === 'start')?.arguments).toMatchObject({
      vendor_session_cursor: null,
    });
    await f.children.at(-1)!.finish();
    await f.core.wait_until_quiescent();
    // The chosen Codex account rejects the transfer. Preserve the message and the reason
    // if the one fresh attempt fails. Check the same timeline that both apps read.
    const extra = f.database.write((tx) =>
      add_account(tx, { program: saved.employee_backend, name: 'Report', now: 1 }),
    );
    sign_in(extra.account_id);
    const before = f.store.read_conversation('chief-conversation')!.latest_sequence;
    await send('finish the totals', { account_id: extra.account_id });
    const transfers = f.children.length;
    await f.children.at(-1)!.finish({
      ending: 'failed',
      account_history_refused: true,
      error_summary: 'Refused saved chat',
    });
    await f.core.wait_until_quiescent();
    const continued = await f.children.at(-1)!.inspect();
    expect(continued.delivered_text.join('')).toContain('check the final section');
    expect(continued.delivered_text.join('').match(/finish the totals/g)).toHaveLength(1);
    expect(started()?.account_id).toBe(extra.account_id);
    await f.children
      .at(-1)!
      .finish({ ending: 'failed', error_summary: 'Report service unavailable' });
    await f.core.wait_until_quiescent();
    expect(f.children).toHaveLength(transfers + 1);
    const record = f.store
      .read_events_after('chief-conversation', before)
      .map((row) => row.payload);
    expect(record.filter((p) => p.kind === 'prompt' && p.sender?.kind === 'owner')).toHaveLength(1);
    expect(record.filter((p) => p.kind === 'turn_ended')).toHaveLength(2);
    for (const lens of ['full', 'focus'] as const) {
      const page = f.database.read((sql) => read_page(sql, 'chief-conversation', lens));
      const shown = JSON.stringify(page.items);
      expect(shown).toContain('Report service unavailable');
      expect(shown).toContain('finish the totals');
      expect(shown).not.toContain('Refused saved chat');
      expect(shown).not.toContain('Continue the last unanswered');
      expect(shown.match(/Continuing from a written summary/g)).toHaveLength(2);
    }
    // While a turn runs, a model change waits. An effort-only change behind it keeps that model.
    await send('busy', {});
    await send('web model', {
      backend_key: saved.employee_backend as never,
      model: 'next-model',
      reasoning_effort: null,
    });
    await send('iphone effort behind it', { reasoning_effort: 'low' });
    // The apps read the change of each waiting message, to say what Send now switches to.
    const shown = f.database.read((sql) =>
      read_conversation_state(sql, {
        conversation_id: 'chief-conversation',
        is_running: true,
        steering_backends: [],
        now_ms: 0,
      }),
    )!;
    expect(shown.held_prompts.map((held) => held.selection_change)).toEqual([
      { model: 'next-model', reasoning_effort: null },
      { model: 'next-model', reasoning_effort: 'low' },
    ]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: a message an earlier build saved before an upgrade names its change in the three older
// fields, and recovery reads it as no change, or as a change with no value. Gap: recovery tests
// only read rows this build wrote. Reuses the scripted core and its held row.
test('a message saved by an earlier build reads back with a whole change', async () => {
  const f = setup();
  await f.start();
  await f.send('running');
  await f.send('held', 'held');
  try {
    const decode = (rewrite: (stored: Record<string, unknown>) => Record<string, unknown>) =>
      f.database.read((sql) => {
        const { payload } = sql.get<{ payload: string }>(
          "SELECT payload FROM messages WHERE message_id='held'",
        )!;
        const { selection_change: _new, ...older } = JSON.parse(payload);
        return decode_message(sql, 'core', JSON.stringify(rewrite(older))).selection_change;
      });
    expect(
      decode((older) => ({
        ...older,
        model_change: null,
        reasoning_effort_change: 'high',
        reasoning_effort_is_set: false,
      })),
    ).toEqual({ model: 'model', reasoning_effort: 'high' });
    expect(decode((older) => ({ ...older, model_change: null }))).toBeNull();
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Risk: a message to the Chief from an unidentified external sender is recorded with a sender
// the record cannot read back, so a steer locks the Chief conversation. Gap: the message
// rules prove only that this sender may reach the Chief. Reuses the scripted core.
test('an external sender reaches a busy and an idle Chief as an ordinary message', async () => {
  const f = setup();
  await f.start();
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: f.database_path,
  });
  f.database.write((tx) =>
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','core')"),
  );
  const clock = buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }));
  const external = {
    principal: { kind: 'unidentified' as const, id: 'unidentified' },
    conversationId: null,
  };
  const send = (id: string, mode: 'steer' | 'queue') =>
    send_message(f.core, f.database, clock, external, { kind: 'chief', id: 'chief' }, id, mode, {
      sender_message_id: id,
    });
  try {
    await f.send('running');
    const child = await f.child;
    await send('steered', 'steer');
    await child.finish();
    await f.core.wait_until_quiescent();
    await send('idle', 'queue');
    await child.finish();
    await f.core.wait_until_quiescent();
    // Read back through the record, the stored sender becomes none and its label names it.
    const prompts = f.store
      .read_events_after('core', 0)
      .flatMap((row) =>
        row.payload.kind === 'prompt'
          ? [
              [
                row.payload.sender_message_id,
                row.payload.mode,
                row.payload.sender,
                row.payload.sender_label,
              ],
            ]
          : [],
      );
    expect(prompts).toEqual(
      expect.arrayContaining([
        ['steered', 'steer', null, 'External sender'],
        ['idle', 'queue', null, 'External sender'],
      ]),
    );
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
