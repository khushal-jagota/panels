/**
 * One real home over a private database, and one machine that a test drives by hand. The machine
 * speaks through the home's own calls, so a test decides what it fetched, took and answered, and
 * where the home stops. A test reads only what an app, an agent or the machine sees.
 */
import Fastify from 'fastify';
import { vi } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import { crashed_copy, fixture, fixture_path } from './ticket_fixture.ts';
import { createConversationRoutes } from '../conversation/routes.ts';
import { delivery_fate_json } from '../conversation/http.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import { deployment_participants } from '../conversation/deploy_interruptions/participants.ts';
import { message_content_text, text_message_content } from '../conversation/message_content.ts';
import { RealClock } from '../core/clock.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { OWNER } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { PromptDeliveryMode } from '../conversation/contracts.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { for_every_built_in_backend, registry_of_factories } from '../drivers/testing/registry.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { native_message_content } from '../executor/backend_events.ts';
import type { WireValue } from '../executor/contracts.ts';
import { HomeExecutor } from '../executor/home_transport.ts';
import { as_object } from '../executor/protocol.ts';
import { executor_remote_recovery } from '../lifecycle/production.ts';
import { conversation_machine_refusal } from '../machines/conversation_machine.ts';
import { run_owner_send, owner_send_outcome } from '../message_delivery/owner_sends.ts';
import { resume_recipient_deliveries } from '../message_delivery/recovery.ts';
import { send_message } from '../message_delivery/service.ts';
import { read_agent_conversation } from '../runtime/conversation_start.ts';

type Command = WireValue<'ChildCommand'>;
const CONVERSATION = 'core';
const CHIEF = { kind: 'chief', id: 'chief' } as const;
const PROMPT_ROWS = {
  prompt: 'delivered',
  prompt_delivery_refused: 'refused',
  prompt_delivery_uncertain: 'uncertain',
  prompt_discarded: 'discarded',
} as Record<string, string>;
export const quiet = (milliseconds = 120) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export function new_home_database(): Database {
  const database = fixture();
  database.write((tx) => {
    tx.run("INSERT INTO conversation_runtime_epoch VALUES (1,'home')");
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id) VALUES ('manager_chief',?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id",
      [CONVERSATION],
    );
  });
  return database;
}

/** The machine process. A replaced process has a new number and remembers what the old one took. */
export class HandMachine {
  incarnation = 1;
  /** Its agent loads a saved session before it takes a prompt. The next home knows it. */
  loads_sessions = false;
  /** After a Stop, the queue waits for the word of the agent. */
  confirms_stops = false;
  /** The steers that the agent names as unread when a Stop comes. */
  unread_steers: string[] = [];
  refuses_prompts = false;
  silent_prompts = false;
  /** New machine code connects before it takes work. */
  finishes_update = false;
  taken_through = 0;
  /** Every message that reached the agent, in order, as the agent reads it. */
  readonly received: string[] = [];
  sequence = 0;
  /** The prompt of the turn that the agent works on. */
  open_prompt: Command | null = null;
  /** The process ends and a new one starts. The new one knows what the old one took. */
  replace(): void {
    this.incarnation += 1;
  }
  identity() {
    return {
      executor_incarnation: `${String(this.incarnation).repeat(8)}-1111-4111-8111-111111111111`,
      protocol_version: PROTOCOL_VERSION,
      spool_format_version: SPOOL_FORMAT_VERSION,
      application_revision: 'test',
      connection_generation: 0,
    };
  }
}

/** One home process. Open it again on the same database and machine to restart the home. */
export async function open_home(database: Database, machine: HandMachine, joined = true) {
  const endpoint = new HomeExecutor(database, new RealClock(), {
    db_path: fixture_path(database),
    changes: new ChangeSignal(),
    media_signal: new AbortController().signal,
    machine_id: ORIGINAL_MAC_MACHINE_ID,
  });
  // The production order: settle turns that no open run holds, then adopt the open runs.
  const start_store = new ConversationStore(database, {
    ...deployment_participants(fixture_path(database)),
    integer_now: () => 100,
  });
  database.write((tx) => start_store.reconcile_in_transaction(tx, endpoint.open_runs()));
  let core!: SqliteProcessConversationSystem;
  const f = setup({
    restart_of: database,
    role_actor: 'chief',
    record: deployment_participants(fixture_path(database)),
    core: {
      execution_refusal: (id) => database.read((sql) => conversation_machine_refusal(sql, id)),
      backend_registry: registry_of_factories(
        for_every_built_in_backend(() => endpoint.runs.as_factory()),
      ),
      remote_recovery: executor_remote_recovery(database, () => core),
    },
  });
  core = f.core;
  for (const entry of core.options.backend_registry.list())
    if (entry.kind === 'live') {
      Object.assign(entry.instance.capabilities.sessions, {
        requiresVerifiedResume: machine.loads_sessions,
      });
      Object.assign(entry.instance.capabilities.turns, {
        requiresCancellationResult: machine.confirms_stops,
      });
    }
  const app = Fastify({ logger: false });
  await app.register(
    createConversationRoutes({ record: { store: f.store, database }, core } as never),
    { prefix: '/api/conversation' } as never,
  );
  endpoint.configure(core, app);
  let leased = joined;
  const lease = () => {
    leased = true;
    return endpoint.lease({
      identity: machine.identity(),
      process_id: 4242,
      mac_wall_clock_ms: Date.now(),
      queue_depth: 0,
      oldest_item_age_ms: 0,
      waiting_conversations: [],
      waiting_conversations_truncated: false,
      working_turns: [],
      admission_stopped: machine.finishes_update,
      manager_workspace_handoff: true,
      going_to_sleep: false,
      cleanup_uncertainties: [],
      legacy_cleanup_notice: null,
    } as never);
  };
  if (f.store.read_conversation(CONVERSATION) === null) {
    await f.start();
    database.write((tx) => tx.run('UPDATE conversations SET machine_id=?', [endpoint.machine_id]));
  } else resume_recipient_deliveries(core);
  await endpoint.start();
  if (joined) await lease();

  /** What the home hands over now. The process keeps each command, also when nobody answers. */
  const fetch = async (): Promise<Command[]> => {
    const reply = await endpoint.poll(machine.identity(), machine.taken_through, 0);
    const commands = reply.commands.map((row) => {
      machine.taken_through = Math.max(machine.taken_through, Number(row.command_sequence));
      return row.child_command!;
    });
    for (const { arguments: args } of commands)
      if (args.kind === 'write_prompt' || args.kind === 'steer')
        // A first prompt starts with the role of the agent.
        machine.received.push(
          message_content_text(native_message_content(args.content)).replace(/^Role\n\n/, ''),
        );
    return commands;
  };
  const answer = (
    command: Command,
    result: object = {},
    disposition: 'succeeded' | 'refused' | 'uncertain' = 'succeeded',
  ) => {
    if (command.operation === 'write_prompt' && disposition === 'succeeded')
      machine.open_prompt = command;
    return endpoint.record_outcomes(machine.identity(), {
      outcomes: [
        {
          command_id: command.command_id,
          model_list: null,
          child_outcome: {
            command_id: command.command_id,
            child: command.child,
            disposition,
            result,
          },
        },
      ],
    } as never);
  };
  const accepted = (command: Command) =>
    ({
      write_prompt: {
        kind: 'prompt_accepted',
        composed_content_delivered: true,
        agent_acceptance_proven: true,
      },
      steer: { kind: 'steer_accepted', composed_content_delivered: true },
      cancel_running_turn: { cancellation: 'published', unread_steers: machine.unread_steers },
    })[command.operation as string] ?? {};
  const item = (
    kind: 'backend_event' | 'child_stopped',
    payload: { child?: { conversation_id: string } },
  ) =>
    endpoint.accept_items(machine.identity(), payload.child!.conversation_id, {
      sender_id: 'machine',
      items: [
        {
          envelope: {
            sender_id: 'machine',
            conversation_id: payload.child!.conversation_id,
            sequence: ++machine.sequence,
            submission_id: `item-${machine.sequence}`,
            kind,
            payload,
            file_dependencies: [],
          },
          sender_refusal: null,
        },
      ],
    } as never);
  const event = (command: Command, method: string, args: object, turn = command.turn) =>
    item(
      'backend_event',
      as_object({ child: command.child, turn, method, arguments: args } as never, 'BackendEvent'),
    );
  /** What a healthy machine does with a command. */
  const accept = async (command: Command) => {
    if (command.operation === 'start')
      await event(command, 'vendor_session_cursor_rebound', { vendor_session_cursor: 's' }, null);
    if (command.operation === 'write_prompt' && machine.silent_prompts) return;
    if (command.operation === 'write_prompt' && machine.refuses_prompts)
      await answer(
        command,
        { error_type: 'BackendPromptRejected', error_message: 'Not now' },
        'refused',
      );
    else if (command.operation === 'stop') await prove_stop(command);
    else await answer(command, accepted(command));
  };
  const prove_stop = (command: Command) =>
    item(
      'child_stopped',
      as_object(
        {
          command_id: command.command_id,
          child: command.child,
          disposition: 'succeeded',
          result: {},
        } as never,
        'CommandOutcome',
      ),
    );

  const work = async (): Promise<Command[]> => {
    const commands = await fetch();
    for (const command of commands) await accept(command);
    return commands;
  };
  /** Wait until the home hands over a command of this kind, and take it without an answer. */
  const take = async (operation: string): Promise<Command> => {
    let found: Command | undefined;
    const wait = { timeout: 10_000, interval: 20 };
    await vi.waitFor(async () => {
      for (const command of await fetch())
        if (command.operation === operation) found = command;
        else await accept(command);
      if (!found) throw new Error(`no ${operation} yet`);
    }, wait);
    return found!;
  };
  /** The conversation that the agent has now. A move gives it a new one. */
  const here = () => read_agent_conversation(database, 'manager_chief') ?? CONVERSATION;
  const get = async (path: string) => {
    const response = await app.inject({ method: 'GET', url: '/api/conversation' + path });
    if (response.statusCode !== 200) throw new Error(`${path}: ${response.body}`);
    return response.json();
  };
  return {
    core,
    here,
    store: f.store,
    endpoint,
    lease,
    fetch,
    /** The home hands its commands over, and the machine process ends before it reads them. */
    lose_reply: () => endpoint.poll(machine.identity(), machine.taken_through, 0),
    answer,
    event,
    work,
    take,
    prove_stop,
    accept,
    cancellations: async (): Promise<string[]> =>
      (await get(`/conversations/${CONVERSATION}/cancellations`)).cancellations.map(
        (row: { outcome: string }) => row.outcome,
      ),
    /** The User's send, as each composer makes it. */
    send: (id: string, mode: PromptDeliveryMode = 'queue', text = id) =>
      run_owner_send(
        database,
        core,
        OWNER,
        CHIEF,
        {
          conversation_id: null,
          owner_read_through_sequence: null,
          backend_key: null,
          model: null,
          reasoning_effort: null,
          content: [{ piece: 'text', text }],
          sender_label: 'You',
          mode,
          sender_message_id: id,
          sent_at_unix_milliseconds: null,
          reconciles_sequence: null,
          provided_fields: new Set(),
        },
        async (body, recording_receipt) => {
          const delivered = await send_message(
            core,
            database,
            new RealClock(),
            { principal: OWNER, conversationId: null },
            CHIEF,
            text_message_content(text),
            body.mode,
            { conversation_id: body.conversation_id, sender_message_id: id, recording_receipt },
          );
          return {
            conversation_id: delivered.conversation_id,
            ...delivery_fate_json(delivered.fate),
          };
        },
      ),
    /** A message from Regular Staff itself, which has no sender. */
    notice: (id: string, text: string) =>
      core.send(CONVERSATION, text_message_content(text), {
        sender_label: 'Panels',
        sender_message_id: id,
        record_refusal: true,
      }),
    /** The status that an app reads for one message. */
    status: (id: string) => owner_send_outcome(database, CHIEF, id)?.outcome ?? null,
    /** The rows of the chat: each message with its outcome, and each end of a turn. */
    chat: (conversation_id = here()) =>
      f.store.read_events_after(conversation_id, 0).flatMap(({ payload }) => {
        if (payload.kind === 'agent_turn_started') return ['agent turn'];
        if (payload.kind === 'turn_ended') return [`turn ${payload.ending}`];
        if (!(payload.kind in PROMPT_ROWS)) return [];
        const row = payload as { sender_message_id: string | null };
        return [`${row.sender_message_id} ${PROMPT_ROWS[payload.kind]}`];
      }),
    /** Every message that the conversation shows as waiting, in order. */
    waiting: async (): Promise<string[]> => {
      const read = await get(`/conversations/${here()}`);
      return [...read.held_prompts, ...read.pending_messages].map((row) => row.sender_message_id);
    },
    queue: async () =>
      (await get(`/conversations/${here()}`)).held_prompts as {
        held_prompt_id: string;
        sender_message_id: string;
        queue_reason: string;
        text: string;
      }[],
    joined: () => leased,
    /** A request of the machine that the home must finish before it stops. */
    hold_door: (milliseconds: number) =>
      (endpoint as unknown as { owned_work(work: () => Promise<void>): Promise<void> }).owned_work(
        () => quiet(milliseconds),
      ),
    /** The agent ends the turn that it works on. */
    end: async () => {
      const prompt = machine.open_prompt;
      machine.open_prompt = null;
      if (prompt !== null) await event(prompt, 'turn_ended', { ending: 'completed' });
    },
    commands: (operation: string) =>
      database.read(
        (sql) =>
          sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM executor_commands WHERE operation=?', [
            operation,
          ])!.n,
      ),
    /** Agents whose end is not yet confirmed. A cleanup that repeats leaves the old one here. */
    open_runs: () =>
      endpoint.runs.retained_runs().filter((run) => !run.retirement_confirmed).length,
    turn_is_open: () => core.runtime_turn(here()) !== null,
    close: async () => {
      const options = { deadline: performance.now() / 1000 + 5 };
      await Promise.all([endpoint.stop(options), core.shutdown(options)]);
      await Promise.all([endpoint.settled(), core.settled()]);
      await app.close();
    },
  };
}
export type Home = Awaited<ReturnType<typeof open_home>>;

/** The database as a crash leaves it right after the home saved this answer, and did no more. */
export async function crash_after_answer(
  home: Home,
  database: Database,
  report: () => Promise<unknown>,
): Promise<Database> {
  let copy: Database | null = null;
  const listener = home.endpoint.mailbox.settled_listener;
  home.endpoint.mailbox.settled_listener = (...settled) => {
    copy ??= crashed_copy(database);
    return listener?.(...settled);
  };
  await report();
  home.endpoint.mailbox.settled_listener = listener;
  if (copy === null) throw new Error('the home saved no answer');
  return copy;
}
