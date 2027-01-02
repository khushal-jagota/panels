import { Readable } from 'node:stream';
/** The behavior-suite driver. Cases name intents; this file turns them into today's routes.
 *
 * One world is one Regular Staff home: the real server composition (`startServer`) on a private
 * database, the SQLite conversation core over the scripted backend, and a fake clock. In test
 * mode the server runs no mover, so the driver owns it and runs them by
 * hand in `settle()`. A restart closes the composition and opens a new one on the same database
 * file. A deploy is a restart with the interruption capture that an update takes between the two.
 *
 * Cases see only the outer edge: Ticket state through the public reads, and the prompts each
 * agent's backend received. When a core part lands, its Ticket changes this file and the cases
 * stay.
 */
import { access_of_agent, acts_without_a_yes_now } from '../../subagents/access.ts';
import { MetricsRuntime } from '../../environments/vps_metrics/runtime.ts';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import { startServer, type StartedServer, type TestCompositionContext } from '../../core/start.ts';
import { SqliteProcessConversationSystem } from '../../conversation/system.ts';
import { ConversationMessageFiles } from '../../conversation/record/message_files.ts';
import { BackendStateStore, save_machine_model_list } from '../../conversation/backend_state.ts';
import { TicketModelSnapshots } from '../../conversation/snapshot/testing/ticket_models.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { ScriptedBackendRegistry } from '../../conversation/testing/scripted_registry.ts';
import { scripted_instance_controls } from '../../drivers/testing/registry.ts';
import { ScriptedChild } from '../../conversation/testing/scripted_child.ts';
import { create_backend_runtime } from '../../conversation/snapshot/composition.ts';
import { RecordingBackendProbeEnvironment } from '../../conversation/snapshot/recording_environment.ts';
import { create_test_environment_runtime } from '../../environments/testing/composition.ts';
import { capture_stopped_database } from '../../environments/updates/interruption_capture.ts';
import * as deploy_recovery from '../../conversation/deploy_interruptions/coordinator.ts';
import {
  canonical_ticket_execution_refusal,
  conversation_execution_refusal,
} from '../../tickets/execution_admission.ts';
import { WAITS } from '../../stalls/registry.ts';
import { Mover } from '../../needs/mover.ts';
import { configured_worker_type_registry } from '../../worker_types/configuration.ts';
import { AttachmentUploadService } from '../../conversation/attachment_uploads/service.ts';
import {
  issue_launch_token,
  REVIEWER_KEY_PREFIX,
  reviewer_agent_key,
} from '../../agent_identity/data.ts';
import { conversations_with_messages_to_deliver } from '../../message_delivery/data/messages.ts';
import { message_content_text } from '../../conversation/message_content.ts';
import {
  BackendPromptRejected,
  BackendSpawnFailed,
  ContextCompacted,
  TurnEnded,
} from '../../conversation/backends/contracts.ts';
import type { AccountLimit, BackendChild } from '../../conversation/backends/contracts.ts';
import { run as run_cli } from '../../cli/main.ts';
import { decode_event_arguments, encode_backend_event } from '../../executor/backend_events.ts';
import type { CommandResult } from '../../cli/contracts.ts';
import type { SentPiece } from '../../conversation/http.ts';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import { ACCOUNT_NOT_SIGNED_IN } from '../../ticket_workspaces/start_failures.ts';
import { AutomaticStartAdmission } from '../../conversation/start_admission/index.ts';
import { NOTICE_SUBMISSION_PREFIX } from '../../needs/contracts.ts';
import { mark } from '../../agent_sign_ins/data.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { seed_machine_lease } from '../../machines/fixture.ts';
import { manager_agent_key } from '../../managers/supervisors.ts';
import { createReadAccess, type ReadAccess } from '../../core/database/index.ts';
import type { TestClock } from '../../core/clock.ts';
import { fixture, fixture_path } from '../ticket_fixture.ts';
import type {
  CommandRunCredentialValue,
  CommandRunEnded,
  CommandRunRequest,
  CommandRunStopRequest,
} from '../../command_runs/contracts.ts';
import {
  CommandRunReceiverSlot,
  end_command_run,
  admit_command_run_credential,
  command_run_credential_value,
  record_command_run,
} from '../../command_runs/home.ts';
import { OWNER } from '../../core/contracts.ts';
import * as ticket_data from '../../tickets/data/index.ts';
import type { ProposalStructure } from '../../tickets/logic/proposal_parts/contracts.ts';
import type { CredentialSecret } from '../../connections/keys/index.ts';
import { saved_keys_at } from '../../testing/saved_keys.ts';
import {
  command_run_receiver,
  type CommandRunTransport,
} from '../../runtime/command_step_start.ts';

/** Each case starts a whole home, and a busy computer needs more than the 5 seconds of Vitest. */
vi.setConfig({ testTimeout: 15_000 });

/** The fake clock starts here and moves only when a case moves it. */
export const START = '2026-12-01T09:00:00+00:00';

export type Holder = 'owner' | 'chief' | { manager: string };
export type Supervisor = 'chief' | { manager: string };
/** Who received a prompt. */
export type Recipient =
  `ticket:${string}` | `manager:${string}` | `reviewer:${string}` | 'chief' | 'unknown';
/** What a prompt is for. Cases match kinds, so a reworded prompt changes `classify` only. */
export type DeliveryKind =
  /** A Worker step: the stage's instruction, after any decision text. */
  | 'step_opener'
  /** A batch of events for a supervisor: proposals filed, failures, recoveries. */
  | 'notice'
  /** The deploy-recovery prompt to an interrupted agent. */
  | 'recovery'
  /** Anything else, such as a direct message. */
  | 'message';
/** One prompt that reached an agent, as the agent's backend received it. */
export interface Delivery {
  readonly to: Recipient;
  /** `turn` started a new turn. `steer` joined the turn that was running. */
  readonly how: 'turn' | 'steer';
  readonly kind: DeliveryKind;
  /** The Ticket the prompt belongs to or names first. */
  readonly ticket: string | null;
  /** For a step opener, the Stage it opens. */
  readonly stage: string | null;
  readonly text: string;
}

function classify(text: string): DeliveryKind {
  if (/take the next step and propose|It is at Stage '/.test(text)) return 'step_opener';
  // A new conversation's first prompt starts with the agent's role text.
  if (/(^|\n)Review these new events/.test(text)) return 'notice';
  if (text.includes('Inspect the interrupted work')) return 'recovery';
  return 'message';
}

type Body = Record<string, unknown>;
export interface Response {
  readonly status: number;
  readonly body: any;
}

/** One principal's use of today's routes. Each call answers with the HTTP response. */
export interface Actor {
  /** A route that has no name of its own here. */
  request(method: string, route: string, body?: Body): Promise<Response>;
  /** As the CLI files it. `older_cli` sends no `read_note`, as a CLI from before that option. */
  propose(
    ticket: string,
    body?: string,
    options?: { read_note?: number; stage?: string; older_cli?: boolean },
  ): Promise<Response>;
  /** The CLI's `ticket show` of the Worker's own Ticket. */
  show(ticket: string): Promise<Response>;
  /** What the Ticket page reads. */
  workspace(ticket: string): Promise<Response>;
  /** Approve the parked proposal. The final approval takes no ceiling. */
  approve(
    ticket: string,
    /** A null holder names no Reviewer, as `ticket approve --ceiling` without `--holder`. */
    options?: { ceiling?: string; holder?: Holder | null; note?: string },
  ): Promise<Response>;
  send_back(ticket: string, note: string | null, attachments?: SentPiece[]): Promise<Response>;
  edit(ticket: string, body: Body): Promise<Response>;
  move(ticket: string, to: Supervisor): Promise<Response>;
  block(ticket: string, blocker: string): Promise<Response>;
  unblock(ticket: string, blocker: string): Promise<Response>;
  backlog(ticket: string): Promise<Response>;
  resume(ticket: string): Promise<Response>;
  preview_delete(ticket: string): Promise<Response>;
  /** `staff ticket delete`. */
  delete(ticket: string, confirmation?: string): Promise<Response>;
  /** `run_on` is another agent, model or account for the Ticket. */
  restart_worker(ticket: string, run_on?: Body): Promise<Response>;
  add_account(program: string, name: string, present_name?: string): Promise<Response>;
  make_default_account(account_id: string): Promise<Response>;
  remove_account(account_id: string): Promise<Response>;
  /** `staff ticket rerun`. */
  rerun(ticket: string): Promise<Response>;
  /** Clear the Ticket's conversation, as the workspace's reset does. */
  reset_conversation(ticket: string): Promise<Response>;
  message(to: { ticket: string } | Supervisor, text: string): Promise<Response>;
  /** The CLI's `send-message`: home answers `accepted` once it holds the message, as it does for
   * an agent's machine, and delivery goes on after the answer. */
  send_message(to: { ticket: string } | Supervisor, text: string): Promise<Response>;
}

export interface CreateOptions {
  supervisor?: Supervisor;
  /** The last Stage that approves itself. Omit it for the server default. */
  ceiling?: string;
  holder?: Holder;
  worker_type?: string;
  stage_review_questions?: Record<string, string[]>;
  blocked_by?: string[];
  title?: string;
  /** A custom workflow, as `staff ticket create` takes it. */
  workflow?: Body;
  /** A model of the scripted Codex, by name. */
  model?: string;
  /** An account of the Codex. */
  account?: string;
}

export interface Attention {
  on: string[];
  raised: Record<string, number>;
}

export interface World {
  /** The services of the running server, for a loop that this world does not start. */
  services(): TestCompositionContext;
  /** Every prompt delivered so far, in order. */
  readonly deliveries: readonly Delivery[];
  /** How many times start admission refused a supervisor notice, so far. */
  refused_notice_starts(): number;
  /** The prompts delivered since the last call. */
  take(): Delivery[];
  /** Every command run the home sent to the Ticket's machine, in order. */
  readonly command_runs: readonly CommandRunRequest[];
  /** Every stop the home sent to a running command. */
  readonly command_stops: readonly CommandRunStopRequest[];
  /** The machine reports how the Ticket's newest run ended. By default: exit 0 with output. */
  end_command(ticket: string, ended?: Partial<CommandRunEnded>): void;
  /** The path of a file in the Ticket folder. */
  ticket_file(ticket: string, path: string): string;
  /** Give a stage of the Ticket parts. No command can do this yet. */
  set_structure(ticket: string, stage: string, structure: ProposalStructure): void;
  /** The owner saves a key in the home's credential store. */
  save_credential(name: string, secret: CredentialSecret): void;
  /**
   * The Ticket's newest run asks the home for a key, as machine code relays it. By default the
   * request comes from the home's own machine. Throws the home's refusal.
   */
  read_command_credential(
    ticket: string,
    name: string,
    options?: { field?: string; machine_id?: string },
  ): CommandRunCredentialValue;
  readonly owner: Actor;
  chief(): Actor;
  manager(id: string): Actor;
  upload_picture(
    manager: string,
    ticket: string,
    filename: string,
  ): Promise<{ piece: SentPiece; check: (conversation: string) => Promise<void> }>;
  /** The Ticket's own Worker. It needs a conversation. */
  worker(ticket: string): Actor;
  /** An agent that no name here reaches, by its conversation. */
  agent(conversation_id: string): Actor;
  child(conversation_id: string): ScriptedChild;
  /** The agent that `to` of a delivery names. */
  reviewer(id: string): Actor;
  end_reviewer_turn(id: string, ending: 'completed' | 'failed'): Promise<void>;
  reviewer_turn_running(id: string): Promise<boolean>;
  /** Whether the home's machine code can start an agent that reviews. */
  machine_starts_reviewers(able: boolean): void;
  /** Whether the home's machine code can start an agent with an added account. */
  machine_takes_accounts(able: boolean): void;
  /** The machine becomes a cloud computer, which has only the sign-in of the home. */
  machine_is_in_the_cloud(): void;
  /** The machine has no login for this account. */
  sign_out(account_id: string): void;
  /** The User removes it while the home has a saved run for each agent on it, as machine code has. */
  remove_running_account(account_id: string): Promise<Response>;
  /** The account that the machine got with each start of the Ticket's agent. Null: its own login. */
  started_on(ticket: string): (string | null)[];
  /** Every new conversation fails with an unexpected error, until the answer is called. */
  break_starts(message: string): () => void;
  create_manager(title?: string): Promise<string>;
  archive_manager(id: string): Promise<Response>;
  restore_manager(id: string): Promise<Response>;
  /** Create a Ticket as the owner. Its Brief is approved at creation. */
  create(options?: CreateOptions): Promise<string>;
  /** The Worker files a proposal and ends its turn. */
  work(ticket: string, body?: string): Promise<void>;
  /** Run the loops until nothing changes. Supervisors answer each notice and end their
   * turn, unless `busy_supervisors` keeps their turns running. */
  settle(options?: { busy_supervisors?: boolean }): Promise<void>;
  advance(seconds: number): void;
  ticket(id: string): Promise<any>;
  /** Text the owner sees in the Ticket conversation. */
  owner_messages(ticket: string): Promise<string[]>;
  /** The revision an open browser reads for the Ticket's workspace. */
  workspace_revision(ticket: string): Promise<string>;
  review(): Promise<any>;
  /** The Tickets that the list of open work and the sidebar show. */
  open_work(): Promise<{ list: string[]; sidebar: string }>;
  /** What asks for the owner's attention about the Ticket: the flags that are on, and how many
   * times each flag rose. A rise is what the owner's devices hear. */
  attention(ticket: string): Attention;
  /** End the Worker's running turn. A late outcome is an end after the step moved on. */
  end_turn(ticket: string, ending?: 'completed' | 'failed'): Promise<void>;
  /** The Worker's tool says that it cannot use the model. The machine lists only these. */
  refuse_model(ticket: string, listed: string[]): Promise<void>;
  /** The turn failed because the sign-in of the home is missing. */
  miss_sign_in(ticket: string): Promise<void>;
  /** The Worker's tool fails the turn with its own words, and says that they mean this limit. */
  reach_limit(ticket: string, limit: AccountLimit): Promise<void>;
  /** End the running turn of a supervisor. */
  end_supervisor_turn(supervisor: Supervisor): Promise<void>;
  /** The Worker asks the User questions in its running turn. */
  ask_questions(ticket: string): Promise<void>;
  turn_running(ticket: string): Promise<boolean>;
  /** Conversations whose waiting messages keep a machine awake. */
  messages_to_deliver(): number;
  /** A conversation's turn runs, read by its id: it outlives a deleted Ticket. */
  conversation_running(conversation_id: string): Promise<boolean>;
  compact(ticket: string): Promise<void>;
  hold_next_steer(ticket: string): Promise<{
    entered(): Promise<void>;
    prompt_content(): Promise<unknown>;
    release(): Promise<void>;
  }>;
  /** What `staff ticket show --decision` gives the Worker, and the header line about it. */
  show_decision(ticket: string): Promise<any>;
  decision_line(ticket: string): Promise<string>;
  /** Run a `staff` command as the Ticket's Worker. */
  worker_cli(ticket: string, args: string[]): Promise<CommandResult>;
  /** Close the composition and open a new one on the same database. */
  restart(options?: { deploy?: boolean }): Promise<void>;
  machine_offline(): void;
  machine_online(): void;
  /** From now on agents take no prompt into a running turn, so a prompt waits for the turn. */
  stop_steering(): void;
  /** From now on a running Codex takes no new access, as the real one. */
  fix_access_at_start(): void;
  /** The backend refuses the next prompt to this Ticket's conversation, even after a restart. */
  refuse_next_prompt(ticket: string): Promise<void>;
  /** While on, every stop of a running turn fails, as one to a machine that does not answer. */
  interrupts_fail(failing: boolean): void;
}

/** What an open browser asks for its sidebar. */
const SIDEBAR = encodeURIComponent(
  JSON.stringify({
    projection_version: 8,
    scope_generation: 1,
    locale: 'en-US',
    selected: { kind: 'chief', id: 'chief' },
    selected_conversation_id: null,
    windows: [
      {
        section: 'active_tickets',
        owner: null,
        group: 'all',
        child_filter: 'all',
        anchor: null,
        direction: 'after',
        limit: 0,
      },
    ],
  }),
);

function holder_body(holder: Holder): Body {
  if (holder === 'owner') return { kind: 'owner', id: 'owner' };
  return supervisor_body(holder);
}
function supervisor_body(supervisor: Supervisor): Body {
  if (supervisor === 'chief') return { kind: 'chief', id: 'chief' };
  return { kind: 'manager', id: supervisor.manager };
}

function target_body(to: { ticket: string } | Supervisor): Body {
  return typeof to === 'object' && 'ticket' in to
    ? { kind: 'ticket', id: to.ticket }
    : supervisor_body(to);
}

/** The environment one server reads. Each world has its own folder. */
function environment(path: string): Record<string, string> {
  const root = dirname(path);
  return {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_WORKSPACE_ROOT: root,
    REGULAR_STAFF_PORT: '0',
    REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:0',
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_FAKE_NOW: START,
    REGULAR_STAFF_DISPATCH_ENABLED: 'false',
    REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(root, 'dispatcher.lock'),
    REGULAR_STAFF_LOGS_DIR: join(root, 'logs'),
    REGULAR_STAFF_BACKUP_DIR: join(root, 'backups'),
    REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(root, 'control.sock'),
    REGULAR_STAFF_APP_ROOT: resolve(import.meta.dirname, '../../..'),
  };
}

/** One running composition. A restart replaces it; the world and its database stay. */
interface Composition {
  readonly server: StartedServer;
  readonly context: TestCompositionContext;
  readonly registry: ScriptedBackendRegistry;
  readonly conversations: SqliteProcessConversationSystem;
  readonly mover: Mover;
  /** The startup recovery this composition runs in the background. Settle waits for it. */
  readonly recovery: Promise<void>[];
}

async function compose(
  path: string,
  now: string,
  monotonic: () => number,
  steering: boolean,
  command_runs: CommandRunTransport,
): Promise<Composition> {
  vi.stubEnv('REGULAR_STAFF_FAKE_NOW', now);
  const recovery: Promise<void>[] = [];
  const run_automatic_recovery = deploy_recovery.run_automatic_recovery;
  const recovery_spy = vi
    .spyOn(deploy_recovery, 'run_automatic_recovery')
    .mockImplementation((...args) => {
      const run = run_automatic_recovery(...args);
      recovery.push(run.catch(() => {}));
      return run;
    });
  const registry = new ScriptedBackendRegistry();
  if (!steering) registry.set_active_steering([]);
  let captured: TestCompositionContext | undefined;
  let conversations: SqliteProcessConversationSystem | undefined;
  // The test host's composition, with the Ticket conversations on scripted local children.
  const server = await startServer({
    createEnvironments: create_test_environment_runtime,
    createBackendServices: (context) =>
      create_backend_runtime({
        database: context.database,
        config: context.config,
        now: () => context.clock.now(),
        environment: new RecordingBackendProbeEnvironment(),
      }),
    createConversationCore(context) {
      const { database, record, clock, changes } = context;
      conversations = new SqliteProcessConversationSystem({
        store: record.store,
        write_admission: context.write_admission,
        execution_refusal: (id) =>
          database.read((sql) =>
            conversation_execution_refusal(sql, id, canonical_ticket_execution_refusal),
          ),
        wait_registry: WAITS,
        backend_registry: registry.registry,
        message_files: new ConversationMessageFiles(context.config.db_path),
        unix_time_now: () => clock.nowUnix(),
        // Automatic starts are paced on this clock. Settle steps it.
        monotonic_now: monotonic,
        require_runtime_ownership: context.require_runtime_ownership,
        require_signal_current: () => context.publication.current_read(),
        save_attempt: context.publication.save_attempt,
        on_shutdown: context.revoke_signal,
        publish_event: (event) => record.live_tail.publish_event(event),
        publish_frame: (id, frame) => record.live_tail.publish_frame(id, frame),
        publish_status_changed: (id) => record.live_tail.publish_status_changed(id),
        emit_change: () => changes.emit(),
        access_at_start: (program, conversation_id) =>
          database.read((sql) => access_of_agent(sql, program, conversation_id)),
        acts_without_a_yes: (program, conversation_id) =>
          database.read((sql) => acts_without_a_yes_now(sql, program, conversation_id)),
        delivery_model_refusal: (backend_key, model_id, conversation_id) =>
          new BackendStateStore(database).delivery_model_refusal(
            backend_key,
            model_id,
            conversation_id,
          ),
      });
      return registry.attach_core(conversations);
    },
    testAreas(context) {
      captured = context;
      return [];
    },
    beforePublication(database) {
      // Production runs the home's Tickets through its machine code, which readiness
      // requires to be present. This world runs them on scripted local children.
      database.write((tx) => seed_machine_lease(tx, HOME_MACHINE_ID), { changeSignal: 'silent' });
    },
  });
  recovery_spy.mockRestore();
  const context = captured!;
  const conversation_system = context.conversationSystem!;
  // The options production composes in lifecycle/background.ts.
  const mover = new Mover({
    database: context.database,
    clock: context.clock,
    conversation_system,
    assert_database_owned: context.require_runtime_ownership,
    workspace_context: {
      db_path: context.config.db_path,
      workspace_root: context.config.workspace_root,
      automatic_tickets_created_after: context.config.automatic_tickets_created_after,
    },
    steps: {
      connect_database: () => context.database,
      conversation_system,
      worker_type_registry: configured_worker_type_registry(),
      now: () => context.clock.nowUnix(),
      message_files: new ConversationMessageFiles(context.config.db_path),
      upload_service: new AttachmentUploadService(context.database, context.config.db_path),
      command_runs,
    },
  });
  return { server, context, registry, conversations: conversations!, mover, recovery };
}

async function stop(current: Composition): Promise<void> {
  await current.mover.stop({ deadline: performance.now() / 1000 + 30 });
  await current.server.close({ deadline: performance.now() / 1000 + 30 });
  await current.registry.close();
}

/** Who a conversation belongs to, read through the world's own connection. */
function recipient_of(reader: ReadAccess, conversation_id: string): Recipient {
  return reader.read((sql) => {
    const ticket =
      sql.get<{ id: string }>('SELECT id FROM tickets WHERE conversation_id=?', [conversation_id])
        ?.id ??
      sql.get<{ ticket_id: string }>(
        'SELECT ticket_id FROM ticket_conversations WHERE conversation_id=?',
        [conversation_id],
      )?.ticket_id;
    if (ticket) return `ticket:${ticket}` as const;
    const agent = sql.get<{ agent_key: string }>(
      'SELECT agent_key FROM agents WHERE conversation_id=?',
      [conversation_id],
    )?.agent_key;
    if (agent === 'manager_chief') return 'chief';
    if (agent?.startsWith(REVIEWER_KEY_PREFIX))
      return `reviewer:${agent.slice(REVIEWER_KEY_PREFIX.length)}` as const;
    if (agent?.startsWith('manager_')) return `manager:${agent.slice('manager_'.length)}` as const;
    return 'unknown';
  });
}

/** Open a world for the running test. It closes when the test finishes. */
export async function open_world(): Promise<World> {
  const seed = fixture();
  const path = fixture_path(seed);
  seed.write((tx) => {
    // The rows application bootstrap writes and the rules seed lacks.
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'behavior-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'behavior')");
    tx.run(
      `INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) SELECT 1,manager_backend,manager_model,
        manager_reasoning_effort FROM managers WHERE id='chief'`,
    );
  });
  for (const [key, value] of Object.entries(environment(path))) vi.stubEnv(key, value);
  // No behavior reads VPS metrics, and their sampler and readers were most of each server start.
  vi.spyOn(MetricsRuntime.prototype, 'start').mockResolvedValue();

  let monotonic_seconds = 1000;
  let now = START;
  let steering = true;
  // The home's own command run records and receiver, with the Ticket's machine played by the
  // case: `end_command` reports a run's ending as machine code's outbox would.
  const command_runs: CommandRunRequest[] = [];
  // Each world's database is a file in one shared folder, so its saved keys get their own.
  const saved_keys = () => saved_keys_at(current.context.database, path + '.home/db.sqlite');
  const command_stops: CommandRunStopRequest[] = [];
  const transport: CommandRunTransport = {
    async send_command_run(machine_id, request, options = {}) {
      current.context.database.write((tx) => {
        record_command_run(tx, request, machine_id, randomUUID(), Date.now());
        options.in_transaction?.(tx);
      });
      command_runs.push(request);
    },
    async stop_command_run(_machine_id, request) {
      command_stops.push(request);
    },
  };
  let current = await compose(path, now, () => monotonic_seconds, steering, transport);
  // A delivery can land while one composition closes and before the next opens, so the
  // recorder reads through its own connection.
  const reader = createReadAccess(path);
  const deliveries: Delivery[] = [];
  const recorder_failures: unknown[] = [];
  let taken = 0;
  const record = (conversation_id: string, how: 'turn' | 'steer', text: string) => {
    // A recorder fault must not change a delivery fate. Settle reports it.
    try {
      const to = recipient_of(reader, conversation_id);
      const ticket = to.startsWith('ticket:')
        ? to.slice('ticket:'.length)
        : (/\b(t_[a-z0-9]{8})\b/.exec(text)?.[1] ?? null);
      const kind = classify(text);
      const stage =
        kind === 'step_opener' ? (/It is at Stage '([a-z0-9_]+)'/.exec(text)?.[1] ?? null) : null;
      deliveries.push({ to, how, kind, ticket, stage, text });
    } catch (error) {
      recorder_failures.push(error);
    }
  };
  // Start admission's answers to supervisor notices, as the mover asked for them.
  let refused_notice_starts = 0;
  const try_start = AutomaticStartAdmission.prototype.try_start;
  vi.spyOn(AutomaticStartAdmission.prototype, 'try_start').mockImplementation(function (
    this: AutomaticStartAdmission,
    request,
  ) {
    const admitted = try_start.call(this, request);
    if (!admitted && request.identity.startsWith(NOTICE_SUBMISSION_PREFIX))
      refused_notice_starts += 1;
    return admitted;
  });
  // Conversations whose next prompt the backend refuses, as a provider refusal does.
  const refusals: string[] = [];
  // What the machine got with each start of an agent, and the accounts without a login there.
  const child_starts: ResolvedConversationStart[] = [];
  const signed_out = new Set<string>();
  const start_child = ScriptedChild.prototype.start;
  vi.spyOn(ScriptedChild.prototype, 'start').mockImplementation(async function (
    this: ScriptedChild,
    start,
    ...rest
  ) {
    child_starts.push(start);
    if (start.account_id !== undefined && signed_out.has(start.account_id))
      throw new BackendSpawnFailed(ACCOUNT_NOT_SIGNED_IN);
    return start_child.call(this, start, ...rest);
  });
  const write_prompt = ScriptedChild.prototype.write_prompt;
  const steer = ScriptedChild.prototype.steer;
  vi.spyOn(ScriptedChild.prototype, 'write_prompt').mockImplementation(async function (
    this: ScriptedChild,
    token,
    content,
    options,
  ) {
    const refused = refusals.indexOf(token.conversation_id);
    if (refused >= 0) {
      refusals.splice(refused, 1);
      throw new BackendPromptRejected('The provider refused this prompt.');
    }
    const accepted = await write_prompt.call(this, token, content, options);
    record(token.conversation_id, 'turn', message_content_text(content));
    return accepted;
  });
  vi.spyOn(ScriptedChild.prototype, 'steer').mockImplementation(async function (
    this: ScriptedChild,
    token,
    content,
    options,
  ) {
    const outcome = await steer.call(this, token, content, options);
    record(token.conversation_id, 'steer', message_content_text(content));
    return outcome;
  });
  onTestFinished(async () => {
    try {
      await stop(current);
    } finally {
      reader.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  const call = async (
    method: string,
    route: string,
    body: Body | undefined,
    authorization: string | null,
  ): Promise<Response> => {
    const response = await fetch(current.server.address + '/api' + route, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(authorization === null ? {} : { authorization }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* A plain-text answer stays text. */
    }
    return { status: response.status, body: parsed };
  };
  const ok = (response: Response): any => {
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body;
  };
  const read_ticket = async (id: string) =>
    ok(await call('GET', `/tickets?detail=full&id=${id}`, undefined, null));

  const actor = (authorization: () => string | null): Actor => {
    const as = (method: string, route: string, body?: Body) =>
      call(method, route, body, authorization());
    // Approve and send back are the one decide command. A refused decision answers like the
    // routes it replaced, with the refusal's status.
    const decide = async (ticket: string, command: Body): Promise<Response> => {
      const operation = `${ticket}:${command.proposal_id}:${command.decision}:${randomUUID()}`;
      const response = await as(
        'POST',
        `/tickets/${ticket}/decision-operations/${encodeURIComponent(operation)}`,
        command,
      );
      const error = response.body?.receipt?.error;
      return error
        ? { status: error.code === 'agent_forbidden' ? 403 : 400, body: { error } }
        : response;
    };
    return {
      request: as,
      show: (ticket) => as('GET', `/tickets/${ticket}/worker-self`),
      workspace: (ticket) => as('GET', `/tickets/${ticket}/workspace`),
      propose: (ticket, body = 'Proposal.', options = {}) =>
        as('POST', `/tickets/${ticket}/propose`, {
          body,
          ...(options.older_cli ? {} : { read_note: options.read_note ?? null }),
          ...(options.stage === undefined ? {} : { expected_stage: options.stage }),
        }),
      async approve(ticket, options = {}) {
        // The CLI's `ticket approve`: read the parked proposal, then decide it.
        const detail = await read_ticket(ticket);
        const proposal = detail.pending_proposal;
        if (!proposal) throw new Error(`${ticket} has no proposal to approve`);
        const final_approval = detail.workflow.advance?.[detail.stage] === 'done';
        return decide(ticket, {
          decision: 'approve',
          field: proposal.field,
          proposal_id: proposal.proposal_id,
          ...(options.note === undefined ? {} : { message: options.note }),
          ...(final_approval
            ? {}
            : {
                next_ceiling: options.ceiling ?? 'none',
                ...(options.holder === null
                  ? {}
                  : { next_holder: holder_body(options.holder ?? 'owner') }),
              }),
        });
      },
      async send_back(ticket, note, attachments) {
        // The CLI's `ticket send-back`.
        const detail = await read_ticket(ticket);
        const proposal = detail.pending_proposal;
        if (!proposal) throw new Error(`${ticket} has no proposal to send back`);
        return decide(ticket, {
          decision: 'send_back',
          field: proposal.field,
          proposal_id: proposal.proposal_id,
          message: note,
          ...(attachments === undefined ? {} : { attachments }),
        });
      },
      edit: (ticket, body) => as('PATCH', `/tickets/${ticket}`, body),
      move: (ticket, to) => as('PATCH', `/tickets/${ticket}`, { manager: supervisor_body(to) }),
      block: (ticket, blocker) => as('PUT', `/collections/blockers/${ticket}/${blocker}`, {}),
      unblock: (ticket, blocker) => as('DELETE', `/collections/blockers/${ticket}/${blocker}`),
      backlog: (ticket) => as('POST', `/tickets/${ticket}/backlog`, {}),
      resume: (ticket) => as('POST', `/tickets/${ticket}/resume`, {}),
      preview_delete: (ticket) => as('GET', `/tickets/${ticket}/deletion`),
      delete: (ticket, confirmation) =>
        as(
          'DELETE',
          `/tickets/${ticket}` +
            (confirmation === undefined ? '' : `?confirmation=${confirmation}`),
        ),
      restart_worker: (ticket, run_on = {}) =>
        as('POST', `/tickets/${ticket}/restart-worker`, run_on),
      add_account: (program, name, present_name) =>
        as('POST', '/agent-accounts', { program, name, present_name }),
      make_default_account: (id) => as('PATCH', `/agent-accounts/${id}`, { is_default: true }),
      remove_account: (id) => as('POST', `/agent-accounts/${id}/remove`, {}),
      rerun: (ticket) => as('POST', `/tickets/${ticket}/restart-worker`, { rerun_command: true }),
      reset_conversation: (ticket) => as('POST', `/tickets/${ticket}/conversation/reset`, {}),
      message(to, text) {
        // Without a message_id the route answers after delivery, with its fate.
        return as('POST', '/messages/send', { target: target_body(to), message: text });
      },
      send_message(to, text) {
        return as('POST', '/messages/send', {
          target: target_body(to),
          message: text,
          message_id: randomUUID(),
        });
      },
    };
  };
  const conversation_of = (sql: string, key: string): string | null =>
    current.context.database.read(
      (read) => read.get<{ conversation_id: string | null }>(sql, [key])?.conversation_id ?? null,
    );
  const ticket_conversation = (ticket: string) =>
    conversation_of('SELECT conversation_id FROM tickets WHERE id=?', ticket);
  const agent_conversation = (agent_key: string) =>
    conversation_of('SELECT conversation_id FROM agents WHERE agent_key=?', agent_key);
  // An agent proves who it is with its conversation's launch token.
  const token = (conversation_id: string | null, who: string): string => {
    if (!conversation_id) throw new Error(`${who} has no conversation`);
    return 'Bearer ' + issue_launch_token(current.context.database, conversation_id);
  };
  const supervisor_conversation = (supervisor: Supervisor) =>
    agent_conversation(
      supervisor === 'chief' ? 'manager_chief' : manager_agent_key(supervisor.manager),
    );
  const running = (conversation_id: string | null) =>
    conversation_id === null
      ? Promise.resolve(false)
      : current.context.conversationSystem!.is_running(conversation_id);
  const end = async (conversation_id: string | null, ending: 'completed' | 'failed') => {
    if (!(await running(conversation_id))) throw new Error('no turn is running');
    await current.registry.child(conversation_id!).finish({ ending });
  };

  const worker_cli = (ticket: string, args: string[]) => {
    const credential = token(ticket_conversation(ticket), 'the Worker').slice('Bearer '.length);
    return run_cli(args, {
      REGULAR_STAFF_SERVER_URL: current.server.address,
      REGULAR_STAFF_ACTOR: 'worker',
      REGULAR_STAFF_TICKET_ID: ticket,
      REGULAR_STAFF_LAUNCH_TOKEN: credential,
    });
  };
  const show = async (ticket: string, args: string[]): Promise<string> => {
    const result = await worker_cli(ticket, ['ticket', 'show', ...args]);
    expect(result.exit_code, result.stderr).toBe(0);
    return result.stdout;
  };

  /** Quiet means a whole pass that commits nothing, delivers nothing and ends no turn. A step
   * that waits for a running turn is retried each pass without a write, so it counts as quiet. */
  const settle = async (options: { busy_supervisors?: boolean } = {}) => {
    const trace: string[] = [];
    for (let pass = 0; pass < 25; pass++) {
      await Promise.all(current.recovery);
      if (recorder_failures.length) throw recorder_failures[0];
      monotonic_seconds += 1;
      let commits = 0;
      const unsubscribe = current.context.changes.subscribe(() => (commits += 1));
      const delivered = deliveries.length;
      let ended = 0;
      try {
        const started = (await current.mover.poll_once()).length;
        await current.mover.drain();
        if (!options.busy_supervisors) {
          const supervisors = current.context.database.read((sql) =>
            sql.all<{ conversation_id: string }>(
              'SELECT conversation_id FROM agents WHERE conversation_id IS NOT NULL',
            ),
          );
          for (const { conversation_id } of supervisors)
            if (await running(conversation_id)) {
              await current.registry.child(conversation_id).finish();
              ended += 1;
            }
        }
        await current.conversations.wait_until_quiescent();
        // The change signal can arrive after the commit's own turn of the event loop.
        await new Promise((resolve) => setImmediate(resolve));
        trace.push(
          `started=${started} ended=${ended} commits=${commits} delivered=${deliveries.length - delivered}`,
        );
      } finally {
        unsubscribe();
      }
      if (!commits && !ended && deliveries.length === delivered) return;
    }
    throw new Error('the world did not settle in 25 passes:\n' + trace.slice(-5).join('\n'));
  };

  const world: World = {
    services: () => current.context,
    deliveries,
    command_runs,
    command_stops,
    end_command(ticket, ended = {}) {
      const request = command_runs.filter((run) => run.ticket_id === ticket).at(-1);
      if (!request) throw new Error(`${ticket} has no command run`);
      const slot = new CommandRunReceiverSlot();
      slot.receiver = command_run_receiver(() => current.context.clock.nowUnix());
      current.context.database.write((tx) =>
        end_command_run(
          tx,
          HOME_MACHINE_ID,
          {
            attempt_id: request.attempt_id,
            ticket_id: ticket,
            ending: 'exited',
            exit_status: 0,
            output: 'All checks pass.\n',
            output_too_large: false,
            log_tail: null,
            checkout_changed: false,
            run_record: `command-runs/${request.attempt_id}`,
            detail: null,
            started_at_ms: 1,
            ended_at_ms: 2,
            ...ended,
          },
          slot,
        ),
      );
    },
    ticket_file: (ticket, path) =>
      join(dirname(current.context.config.db_path), 'files', 'tickets', ticket, path),
    set_structure(ticket, stage, structure) {
      current.context.database.write((tx) => {
        const { workflow } = ticket_data.read_ticket(tx, ticket);
        const stages = workflow.stages.map((s) => (s.id === stage ? { ...s, structure } : s));
        tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [
          JSON.stringify({ ...workflow, stages }),
          ticket,
        ]);
      });
    },
    save_credential(name, secret) {
      saved_keys().save({ reference: { scheme: 'local', name }, auth_kind: secret.kind, secret });
    },
    read_command_credential(ticket, name, options = {}) {
      const request = command_runs.filter((run) => run.ticket_id === ticket).at(-1);
      if (!request) throw new Error(`${ticket} has no command run`);
      const read = {
        attempt_id: request.attempt_id,
        ticket_id: ticket,
        name,
        field: options.field ?? null,
      };
      current.context.database.read((sql) =>
        admit_command_run_credential(sql, options.machine_id ?? HOME_MACHINE_ID, read),
      );
      return command_run_credential_value(read, saved_keys());
    },
    refused_notice_starts: () => refused_notice_starts,
    take() {
      const fresh = deliveries.slice(taken);
      taken = deliveries.length;
      return fresh;
    },
    owner: actor(() => null),
    chief: () => actor(() => token(agent_conversation('manager_chief'), 'the Chief')),
    async upload_picture(manager, ticket, filename) {
      const { database, config } = current.context;
      const uploads = new AttachmentUploadService(database, config.db_path);
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      );
      const { upload_id } = uploads.reserve(
        { kind: 'manager', id: manager },
        {
          destination: { kind: 'ticket', id: ticket, expected_conversation_id: null },
          filename,
          byte_count: bytes.length,
        },
      );
      await uploads.transfer(upload_id, Readable.from([bytes]));
      const files = new ConversationMessageFiles(config.db_path);
      return {
        piece: { piece: 'attachment_upload', upload_id },
        async check(conversation) {
          const id = database.read((sql) =>
            sql.get<{ stored_file_id: string }>(
              'SELECT stored_file_id FROM conversation_video_uploads WHERE upload_id=?',
              [upload_id],
            ),
          )!.stored_file_id;
          expect(Buffer.from(await files.read(conversation, id))).toEqual(bytes);
        },
      };
    },
    manager: (id) => actor(() => token(agent_conversation(manager_agent_key(id)), `Manager ${id}`)),
    agent: (id) => actor(() => token(id, 'The agent')),
    child: (id) => current.registry.child(id),
    reviewer: (id) =>
      actor(() => token(agent_conversation(reviewer_agent_key(id)), `Reviewer ${id}`)),
    worker: (ticket) => actor(() => token(ticket_conversation(ticket), `the Worker of ${ticket}`)),
    end_reviewer_turn: (id, ending) => end(agent_conversation(reviewer_agent_key(id)), ending),
    reviewer_turn_running: (id) => running(agent_conversation(reviewer_agent_key(id))),
    machine_starts_reviewers(able) {
      current.context.database.write((tx) =>
        tx.run(
          "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.starts_reviewers',json(?)) WHERE machine_id=?",
          [String(able), HOME_MACHINE_ID],
        ),
      );
    },
    machine_takes_accounts(able) {
      current.context.database.write((tx) =>
        tx.run(
          "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json(?)) WHERE machine_id=?",
          [String(able), HOME_MACHINE_ID],
        ),
      );
    },
    machine_is_in_the_cloud: () =>
      current.context.database.write((tx) => mark(tx, HOME_MACHINE_ID)),
    sign_out: (account_id) => void signed_out.add(account_id),
    async remove_running_account(account_id) {
      const { database } = current.context;
      database.write((tx) =>
        tx.run(
          `INSERT INTO machine_runs SELECT f.conversation_id,'behavior',f.conversation_id,'ticket',t.id,f.turn_number,0,'open',?
           FROM conversation_lifecycle_facts f JOIN conversations c USING(conversation_id) JOIN tickets t USING(conversation_id)
           WHERE f.kind='turn' AND f.status='running' AND c.account_id=?`,
          [HOME_MACHINE_ID, account_id],
        ),
      );
      const removed = await call('POST', `/agent-accounts/${account_id}/remove`, {}, null);
      database.write((tx) =>
        tx.run("DELETE FROM machine_runs WHERE executor_incarnation='behavior'"),
      );
      return removed;
    },
    started_on(ticket) {
      const id = ticket_conversation(ticket);
      return child_starts
        .filter((start) => start.conversation_id === id)
        .map((start) => start.account_id ?? null);
    },
    break_starts(message) {
      const start = vi
        .spyOn(current.context.conversationSystem!, 'start_conversation')
        .mockRejectedValue(new Error(message));
      return () => start.mockRestore();
    },
    async create_manager(title = 'Behavior Manager') {
      const body = ok(
        await call(
          'POST',
          '/managers',
          { title, frame: 'Goal.', project_id: 'project_other' },
          null,
        ),
      );
      expect(body.startup).toMatchObject({ fate: 'started' });
      return body.id as string;
    },
    // An iPhone app that is not updated still sends this body.
    archive_manager: (id) => call('POST', `/managers/${id}/archive`, { tickets_to: 'chief' }, null),
    restore_manager: (id) => call('POST', `/managers/${id}/restore`, {}, null),
    async create(options = {}) {
      const body = ok(
        await call(
          'POST',
          '/tickets',
          {
            title: options.title ?? 'Behavior Ticket',
            brief: 'Agreed brief.',
            worker_type: options.worker_type ?? 'coding',
            ...(options.workflow ? { workflow: options.workflow } : {}),
            stage_review_questions: options.stage_review_questions,
            ...(options.model
              ? { employee_backend: 'codex', employee_launch_model: options.model }
              : {}),
            ...(options.account ? { employee_account_id: options.account } : {}),
            ...(options.supervisor ? { manager: supervisor_body(options.supervisor) } : {}),
            ...(options.ceiling ? { ceiling: options.ceiling } : {}),
            ...(options.holder ? { ceiling_holder: holder_body(options.holder) } : {}),
            ...(options.blocked_by ? { blocked_by_ticket_ids: options.blocked_by } : {}),
          },
          null,
        ),
      );
      return body.id as string;
    },
    async work(ticket, body = 'Proposal.') {
      ok(await world.worker(ticket).propose(ticket, body));
      await world.end_turn(ticket);
    },
    settle,
    advance(seconds) {
      const clock = current.context.clock as TestClock;
      now = new Date(clock.now().getTime() + seconds * 1000).toISOString();
      clock.set(now);
    },
    ticket: read_ticket,
    async owner_messages(ticket) {
      const conversation_id = ticket_conversation(ticket);
      if (conversation_id === null) throw new Error('Ticket has no conversation');
      const { events } = ok(
        await call(
          'GET',
          `/conversation/conversations/${conversation_id}/history?limit=100`,
          undefined,
          null,
        ),
      );
      return (events as { kind: string; payload: { text: string } }[])
        .filter((event) => event.kind === 'message_to_owner')
        .map((event) => event.payload.text);
    },
    async workspace_revision(ticket) {
      const key = `/api/tickets/${ticket}/workspace`;
      const keys = encodeURIComponent(JSON.stringify([key]));
      const body = ok(await call('GET', `/resource-versions?keys=${keys}`, undefined, null));
      return body.resources[0].revision;
    },
    review: async () => ok(await call('GET', '/review', undefined, null)),
    open_work: async () => ({
      list: (
        ok(await call('GET', '/tickets?detail=summary', undefined, null)).tickets as {
          id: string;
        }[]
      ).map((ticket) => ticket.id),
      sidebar: JSON.stringify(
        ok(await call('GET', `/navigation/view/snapshot?view=${SIDEBAR}`, undefined, null)),
      ),
    }),
    attention: (ticket) =>
      current.context.database.read((sql) => ({
        on: sql
          .all<{ notification_type: string }>(
            "SELECT notification_type FROM notification_attention_state WHERE subject_kind='ticket' AND subject_id=? AND active=1 ORDER BY notification_type",
            [ticket],
          )
          .map((row) => row.notification_type),
        raised: Object.fromEntries(
          sql
            .all<{ notification_type: string; rises: number }>(
              "SELECT notification_type,count(*) rises FROM notification_attention_edges WHERE subject_kind='ticket' AND subject_id=? AND decided=0 GROUP BY notification_type ORDER BY notification_type",
              [ticket],
            )
            .map((row) => [row.notification_type, row.rises]),
        ),
      })),
    end_turn: (ticket, ending = 'completed') => end(ticket_conversation(ticket), ending),
    async refuse_model(ticket, listed) {
      const source = new TicketModelSnapshots();
      source.models = listed;
      const card = await source.snapshot(parse_backend_instance_id('codex'));
      current.context.database.write((tx) =>
        save_machine_model_list(tx, HOME_MACHINE_ID, card, card.backend_key),
      );
      const child = current.registry.child(ticket_conversation(ticket)!);
      await child.emit(new TurnEnded({ ending: 'failed', model_not_found: true }));
      await child.flush_events();
    },
    async miss_sign_in(ticket) {
      const child = current.registry.child(ticket_conversation(ticket)!);
      await child.emit(new TurnEnded({ ending: 'failed', sign_in_needed: true }));
      await child.flush_events();
    },
    async reach_limit(ticket, account_limit) {
      const child = current.registry.child(ticket_conversation(ticket)!);
      // The tool runs on a machine, so its event crosses to the home as JSON.
      const [method, sent] = encode_backend_event(
        new TurnEnded({ ending: 'failed', error_summary: 'own words', account_limit }),
      );
      await child.emit(
        decode_event_arguments({ method, arguments: JSON.parse(JSON.stringify(sent)) }),
      );
      await child.flush_events();
    },
    end_supervisor_turn: (supervisor) => end(supervisor_conversation(supervisor), 'completed'),
    ask_questions: (ticket) =>
      current.registry.child(ticket_conversation(ticket)!).request_questions(),
    turn_running: (ticket) => running(ticket_conversation(ticket)),
    conversation_running: running,
    messages_to_deliver: () =>
      current.context.database.read(conversations_with_messages_to_deliver).length,
    async compact(ticket) {
      await current.registry.child(ticket_conversation(ticket)!).emit(new ContextCompacted());
    },
    async hold_next_steer(ticket) {
      const child = current.registry.child(ticket_conversation(ticket)!);
      // The scripted child records native input pieces. Enable the file-ready seam used by
      // capable backends so this case crosses the server's real attachment path before the steer.
      const backend: BackendChild = child;
      backend.supports_steer_file_preparation = () => true;
      backend.prepare_steer_files = async () => ({ kind: 'ready', command_id: 'fixture-files' });
      const name = 'send-back-receipt';
      await child.configure('steer', { barrier: name });
      return {
        entered: () => child.wait_for_barrier(name),
        async prompt_content() {
          return (await child.inspect()).calls.findLast((call) => call.command === 'steer')
            ?.arguments.sender_content;
        },
        release: () => child.release(name),
      };
    },
    worker_cli,
    async show_decision(ticket) {
      return JSON.parse(await show(ticket, ['--decision', '--json'])).parts.decision.value;
    },
    async decision_line(ticket) {
      return /^ {2}decision: (.*)$/m.exec(await show(ticket, []))![1]!;
    },
    async restart(options = {}) {
      await stop(current);
      if (options.deploy)
        capture_stopped_database(path, 'behavior-deploy', `capture-${monotonic_seconds}`);
      current = await compose(path, now, () => monotonic_seconds, steering, transport);
    },
    machine_offline() {
      current.context.database.write((tx) =>
        tx.run('UPDATE machine_presence SET last_lease_at_ms=0 WHERE machine_id=?', [
          HOME_MACHINE_ID,
        ]),
      );
    },
    machine_online() {
      current.context.database.write((tx) =>
        tx.run('UPDATE machine_presence SET last_lease_at_ms=? WHERE machine_id=?', [
          Number.MAX_SAFE_INTEGER,
          HOME_MACHINE_ID,
        ]),
      );
    },
    stop_steering() {
      steering = false;
      current.registry.set_active_steering([]);
    },
    fix_access_at_start() {
      scripted_instance_controls(
        current.registry.registry,
        'codex',
      ).capabilities.sessions.fixesAccessAtStart = true;
    },
    async refuse_next_prompt(ticket) {
      const conversation_id = ticket_conversation(ticket);
      if (!conversation_id) throw new Error(`${ticket} has no conversation`);
      refusals.push(conversation_id);
    },
    interrupts_fail(failing) {
      const system = current.context.conversationSystem!;
      if (failing)
        vi.spyOn(system, 'interrupt').mockRejectedValue(new Error('the machine did not answer'));
      else vi.mocked(system.interrupt).mockRestore();
    },
  };
  return world;
}
