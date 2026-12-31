import { BackgroundCommands } from '../../core/background_commands.ts';
import { conversation_settings } from '../../core/environment.ts';
import { codex_manifest } from '../manifest.ts';
import { record_observed_runtime_tools } from '../../../executor/machine/connections/observed_tools.ts';
import { codex_account_limit } from './account_limit.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { StopOptions, OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import {
  scratch_owner,
  worker_ticket_id,
} from '../../../worker_supervision/logic/worker_launch.ts';
import type { LocalChildIdentity } from '../../../conversation/local_child_contracts.ts';
import { JsonNumber } from '../../../core/http/numeric_json.ts';
import { account_history_refusal } from '../../../conversation/backends/failure_summary.ts';
import { portable_history } from './portable_history.ts';
import * as B from '../../../conversation/backends/contracts.ts';
import type {
  OldCopyOff,
  ResolvedConversationStart,
  ComposerCatalogEntry,
  PromptDeliveryMode,
} from '../../../conversation/contracts.ts';
import {
  AnswerFate,
  ComposerCatalogEntryKind as K,
  PromptDeliveryRefusalReason as R,
  WorkspacePathPolicy,
} from '../../../conversation/contracts.ts';
import { ConversationTurnEnding as E } from '../../../conversation/events.ts';
import type { UserInputAnswer } from '../../../conversation/events.ts';
import { answer_file_references } from '../../../conversation/user_input_attachments.ts';
import {
  ComposedMessageDoesNotContainSenderContent,
  MessageText,
  MessageImage,
  MessageFile,
  sender_labeled_composed_message_content,
  text_message_content,
} from '../../../conversation/message_content.ts';
import type { MessageContent } from '../../../conversation/message_content.ts';
import type { ConversationMessageFiles } from '../../../conversation/message_files.ts';
import { MessageFileMissing } from '../../../conversation/record/message_files.ts';
import type { CodexLoginGeneration, CodexLoginRejectionMemory } from './contracts.ts';
import * as P from './protocol.ts';
import {
  CodexAppServerClient,
  CodexAppServerError,
  CodexChildWouldNotStart,
  CodexOutputLineLimitExceeded,
  CodexRequestRejected,
  CodexWireFailed,
} from './client.ts';
import {
  OUTPUT_LINE_LIMIT_REASON,
  RESUME_OPTION_UNSUPPORTED_REASON,
  read_safe_backend_failure,
} from '../../../conversation/backends/safe_failures.ts';
import { child_environment } from './environment.ts';
import type { HomeSignInOnMachine, ShellCommands } from '../../core/executor.ts';
import { HOME_SIGN_IN_NEEDED, app_server_arguments } from './home_sign_in.ts';
import { BackendCliIncompatible } from '../../../conversation/backends/cli_compatibility.ts';
import { codex_home, read_stored_codex_login, RememberedCodexLoginRejection } from './login.ts';
import { CatalogCoordinator, catalog_snapshot, EMPTY_CATALOG_SNAPSHOT } from './catalog.ts';
import type { CatalogInvocation, CatalogSnapshot } from './catalog.ts';
import { CATALOG_REQUEST_TIMEOUT_SECONDS } from './catalog_config.ts';
import { CodexAuthReading, read_a_failed_turn, error_summary_for } from './auth_failure.ts';
import {
  CLIENT_NAME,
  CLIENT_TITLE,
  CLIENT_VERSION,
  INITIALIZE_CAPABILITIES,
  CANCEL_SETTLING_TIMEOUT_SECONDS,
  ASK_WITHDRAWAL_TIMEOUT_SECONDS,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
} from './adapter_configuration.ts';
import {
  CANNOT_ASK_FIRST,
  profile_arguments,
  require_profile,
  thread_access,
  trusted_folder_arguments,
  turn_access,
  write_allowed_command_rules,
} from './access.ts';
import { remove_sandbox_placeholders } from '../../../agent_access/program_settings.ts';
import { asks_first_note } from '../../../agent_access/allowed_commands.ts';
import { TurnInFlight, same_turn } from './turn.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import { observe_promise } from '../../../core/promise_observer.ts';
import type { SelectionChange } from '../../../conversation/logic/run_choice.ts';
import {
  plan_entries,
  changed_files,
  tool_call_started,
  tool_call_finished,
  error_summary,
  normalized_failure_summary,
  goal_inspection_message,
} from './events.ts';
import {
  PERMISSION_ASK_OPTIONS,
  approval_answer,
  permission_ask,
  user_input_questions,
  user_input_answer,
} from './asks.ts';

// Codex merges these per-path choices with the person's disabled skills for this process.
export function shared_skill_arguments(paths: readonly string[] | undefined): string[] {
  if (!paths?.length) return [];
  return [
    '-c',
    'skills.config=[' +
      paths.map((path) => '{path=' + JSON.stringify(path) + ', enabled=false}').join(',') +
      ']',
  ];
}
export interface CodexChildLaunch {
  argv: readonly string[];
  shell_commands?: ShellCommands;
  environment_overrides?: readonly (readonly [string, string])[];
  home_sign_in?: HomeSignInOnMachine;
}
export function codex_app_server_child_launch(options: {
  shell_commands?: ShellCommands;
  environment?: Readonly<NodeJS.ProcessEnv>;
  codex_executable: string;
  panels_server_url: string;
  home_sign_in?: HomeSignInOnMachine;
}): CodexChildLaunch {
  const path = options.shell_commands?.non_login_path;
  const environment = options.environment ?? process.env;
  return {
    shell_commands: options.shell_commands,
    argv: [
      options.codex_executable,
      ...app_server_arguments(options.home_sign_in),
      ...(path ? ['-c', 'allow_login_shell=false'] : []),
    ],
    home_sign_in: options.home_sign_in,
    environment_overrides: [
      ...conversation_settings(path ? { ...environment, PATH: path } : environment, codex_manifest),
      ['REGULAR_STAFF_SERVER_URL', options.panels_server_url],
    ],
  };
}
export type CodexClient = Pick<
  CodexAppServerClient,
  | 'start'
  | 'stop'
  | 'request'
  | 'begin_request'
  | 'finish_request'
  | 'notify'
  | 'respond'
  | 'respond_with_error'
  | 'is_alive'
  | 'end_reason'
  | 'standard_error_tail'
  | 'standard_error_bytes_so_far'
  | 'standard_error_since'
  | 'settle_standard_error'
> & {
  readonly ended_by_output_line_limit?: boolean;
  confirm_cli_compatible?: CodexAppServerClient['confirm_cli_compatible'];
  local_child_identity?: () => Promise<LocalChildIdentity | null>;
  settled?: () => Promise<void>;
};
type ClientFactory = (
  options: ConstructorParameters<typeof CodexAppServerClient>[0],
) => CodexClient;
export function session_format(cursor: string): B.SavedSessionFormat {
  return {
    folder: 'sessions',
    directories: [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/],
    matches: (file) =>
      /^rollout-\d{4}-\d{2}-\d{2}T[\d-]+-/.test(file) && file.endsWith(`-${cursor}.jsonl`),
    lookup_directories: (file) =>
      file.slice('rollout-'.length, 'rollout-YYYY-MM-DD'.length).split('-'),
    session_id: (entry) =>
      entry.type === 'session_meta' ? (entry.payload as { id?: string })?.id : undefined,
    portable_history,
  };
}
interface ChildOptions {
  prepare_session?: B.PrepareSession;
  child_processes: OwnedChildProcesses;
  launch: CodexChildLaunch;
  resolved_start: ResolvedConversationStart;
  event_sink: B.BackendEventSink;
  message_files: ConversationMessageFiles;
  remembered_login_rejection?: CodexLoginRejectionMemory;
  client_factory?: ClientFactory;
  worker_supervision?: WorkerSupervisionRuntime;
}
interface PromptOptions {
  sender_label: string;
  sender_content: MessageContent;
  sender_message_count?: number;
  mode: PromptDeliveryMode;
  selection_change: SelectionChange | null;
  automatic_compaction?: boolean;
}
function same_generation(
  one: CodexLoginGeneration | null,
  other: CodexLoginGeneration | null,
): boolean {
  return (
    one !== null &&
    other !== null &&
    one.account_id === other.account_id &&
    one.last_refresh === other.last_refresh
  );
}
function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function rejected_exclude_turns(error: unknown): boolean {
  if (!(error instanceof CodexRequestRejected) || error.method !== 'thread/resume') return false;
  if (error.code !== -32600 && error.code !== -32602) return false;
  // An error about another field can list excludeTurns among the names it expected.
  return [error.rejection_message, error.data].some(
    (detail) =>
      typeof detail === 'string' &&
      /\b(?:unknown|unrecognized|unsupported|unexpected) (?:field|parameter|option|argument|property|key):? ?[`'"]?excludeTurns\b/i.test(
        detail,
      ),
  );
}
function prompt_write_error(error: CodexAppServerError): B.BackendAdapterError {
  if (error instanceof CodexWireFailed && !error.request_may_have_been_written)
    return new B.PromptWriteRefused(text(error), { cause: error });
  return new B.PromptWriteFailed(text(error), { cause: error });
}
/** Nothing answers there. An entry that is off needs an address all the same. */
const OFF_ADDRESS = 'http://127.0.0.1:9/off';
function wire(value: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined && item !== null),
  );
}
export class CodexAppServerBackendChild implements B.BackendChild {
  private readonly launch: CodexChildLaunch;
  private resolved_start: ResolvedConversationStart;
  private readonly sink: B.BackendEventSink;
  private readonly prepare_session?: B.PrepareSession;
  private readonly message_files: ConversationMessageFiles;
  private readonly rejection: CodexLoginRejectionMemory;
  private readonly home: string;
  private readonly client: CodexClient;
  private thread_id: string | null = null;
  private thread_is_ephemeral = false;
  /** Codex before 0.136 does not repeat the id of a message that it reads. */
  private repeats_message_ids = false;
  default_model_ids?: string[];
  private model: string | null;
  private reasoning_effort: string | null;
  private turn: TurnInFlight | null = null;
  private first_turn = true;
  private stderr_next_turn = 0;
  private readonly agent_turn_cancel = new AbortController();
  private readonly child_threads = new Set<string>();
  private readonly background_tasks = new Set<string>();
  private readonly commands = new Map<
    string,
    { turn_id: string; description: string; process_id: string | null }
  >();
  private readonly background_commands = new BackgroundCommands();
  private asks_raised = 0;
  private catalog: CatalogSnapshot = EMPTY_CATALOG_SNAPSHOT;
  private published_catalog: readonly ComposerCatalogEntry[] | null = null;
  private catalog_publish: Promise<void> = Promise.resolve();
  private readonly stop_operations = new Set<Promise<void>>();
  private readonly coordinator: CatalogCoordinator;
  constructor(options: ChildOptions) {
    this.launch = options.launch;
    this.resolved_start = options.resolved_start;
    this.sink = options.event_sink;
    this.prepare_session = options.prepare_session;
    this.message_files = options.message_files;
    this.rejection = options.remembered_login_rejection ?? new RememberedCodexLoginRejection();
    this.home = codex_home(Object.fromEntries(options.launch.environment_overrides ?? []));
    this.model = options.resolved_start.model;
    this.reasoning_effort = options.resolved_start.reasoning_effort;
    this.client = (options.client_factory ?? ((config) => new CodexAppServerClient(config)))({
      child_processes: options.child_processes,
      worker_supervision: options.worker_supervision,
      description: options.resolved_start.conversation_id,
      handler: {
        on_notification: (method, notification) =>
          this.on_notification(method, notification as P.ConsumedNotification),
        on_server_request: (method, id, params) =>
          this.on_server_request(method, id, params as P.HandledServerRequest),
        on_child_ended: () => this.on_child_ended(),
      },
    });
    this.coordinator = new CatalogCoordinator({
      read_skills: async () =>
        P.SkillsListResponse.read(
          await this.catalog_request('skills/list', {
            cwds: [this.resolved_start.workspace_folder],
          }),
        ),
      read_plugins: async () =>
        P.PluginInstalledResponse.read(
          await this.catalog_request('plugin/installed', {
            cwds: [this.resolved_start.workspace_folder],
          }),
        ),
      read_installed: async () =>
        P.AppsInstalledResponse.read(
          await this.catalog_request('app/installed', {
            threadId: this.bound_thread(),
            forceRefresh: true,
          }),
        ),
      read_metadata: async (ids: string[]) =>
        P.AppsReadResponse.read(
          await this.catalog_request('app/read', {
            appIds: ids,
            threadId: this.bound_thread(),
            includeTools: false,
          }),
        ),
      publish: () => this.publish_catalog(),
    });
  }
  private get asks_first(): boolean {
    return this.resolved_start.asks_first === true;
  }
  async local_child_identity(): Promise<LocalChildIdentity | null> {
    return this.client.local_child_identity?.() ?? null;
  }
  async confirm_cli_compatible(): Promise<void> {
    try {
      await this.client.confirm_cli_compatible?.(
        this.launch.argv[0]!,
        Object.fromEntries(this.launch.environment_overrides ?? []),
      );
    } catch (error) {
      if (error instanceof BackendCliIncompatible)
        throw new B.BackendSpawnFailed(text(error), { cause: error });
      throw error;
    }
  }
  async start(
    resolved_start: ResolvedConversationStart,
    options: Parameters<B.BackendChild['start']>[1],
  ): Promise<void> {
    if (resolved_start.workspace_path_policy === WorkspacePathPolicy.executor_default)
      throw new B.BackendSpawnFailed('executor workspace requires native resolution');
    this.resolved_start = resolved_start;
    this.model = resolved_start.model;
    this.reasoning_effort = resolved_start.reasoning_effort;
    const identity = resolved_start.role_materials?.identity_environment_variables ?? [];
    const environment = child_environment({
      overrides: this.launch.environment_overrides,
      identity,
    });
    try {
      if (this.asks_first) {
        // A crash of the machine can have left them.
        await this.remove_placeholders();
        await write_allowed_command_rules(
          resolved_start.workspace_folder,
          this.launch.shell_commands,
        );
      }
      await this.client.start({
        argv: [
          ...this.launch.argv,
          ...trusted_folder_arguments(resolved_start.workspace_folder),
          ...shared_skill_arguments(resolved_start.shared_skill_originals),
          ...(this.asks_first ? profile_arguments() : []),
        ],
        environment,
        working_directory: resolved_start.workspace_folder,
        conversation_id: resolved_start.conversation_id,
        worker_ticket_id: worker_ticket_id(resolved_start),
        scratch_owner: scratch_owner(resolved_start),
        supervision_reporter: this.sink.record_local_child_supervision?.bind(this.sink),
        custody_reporter: this.sink.record_local_child_custody?.bind(this.sink),
      });
    } catch (error) {
      if (error instanceof CodexChildWouldNotStart)
        throw new B.BackendSpawnFailed(text(error), { cause: error });
      throw error;
    }
    let session: B.PreparedSession | undefined;
    try {
      try {
        await this.client.request('initialize', {
          clientInfo: { name: CLIENT_NAME, title: CLIENT_TITLE, version: CLIENT_VERSION },
          capabilities: INITIALIZE_CAPABILITIES,
        });
        await this.client.notify('initialized');
      } catch (error) {
        if (error instanceof CodexOutputLineLimitExceeded)
          throw new B.BackendSpawnFailed(OUTPUT_LINE_LIMIT_REASON, { cause: error });
        if (error instanceof CodexAppServerError) {
          const why = await this.with_standard_error(text(error));
          throw new B.BackendSpawnFailed(
            this.asks_first && why.includes('default_permissions') ? CANNOT_ASK_FIRST : why,
            { cause: error },
          );
        }
        throw error;
      }
      // Initialization needs only the Ticket home. Thread creation can read repository files.
      if (options.before_thread) await options.before_thread();
      const parameters = wire({
        cwd: resolved_start.workspace_folder,
        model: resolved_start.model || undefined,
        ...thread_access(this.resolved_start),
        developerInstructions:
          options.notice || this.asks_first
            ? [
                resolved_start.role_materials?.role_text,
                options.notice?.text,
                this.asks_first ? asks_first_note(this.launch.shell_commands?.staff_command) : null,
              ]
                .filter(Boolean)
                .join('\n\n')
            : resolved_start.role_materials?.role_text,
        // Codex pins the request effort when the thread starts or resumes. An effort sent only
        // with a turn reaches the model as a later note and leaves the pinned default in force.
        config: {
          'features.wake_on_agent_messages': false,
          ...(resolved_start.reasoning_effort === null
            ? {}
            : { model_reasoning_effort: resolved_start.reasoning_effort }),
        },
      });
      const old_copies = new Map(
        resolved_start.old_copies_off?.map(({ name, kind }) => [name, kind]),
      );
      const cursor = options.vendor_session_cursor;
      if (cursor !== null && !/\S/.test(cursor))
        throw new B.SessionLoadFailed('codex cannot resume a blank thread id');
      session =
        cursor === null ? undefined : await this.prepare_session?.(cursor, session_format(cursor));
      const method = cursor === null ? 'thread/start' : 'thread/resume';
      let response: P.ThreadStartResponse;
      try {
        const request = () =>
          this.request_without(old_copies, parameters.config as object, (config) =>
            this.client.request(method, {
              ...(cursor === null
                ? {}
                : {
                    threadId: cursor,
                    ...(session ? { path: session.path } : {}),
                    excludeTurns: true,
                  }),
              ...parameters,
              config,
            }),
          );
        const result = session?.lookup ? await session.lookup(request) : await request();
        try {
          response = P.ThreadResumeResponse.read(result);
        } catch (error) {
          throw new B.SessionLoadFailed(
            `codex answered ${method} with something this cannot read: ${text(error)}`,
            { cause: error },
          );
        }
      } catch (error) {
        if (error instanceof CodexOutputLineLimitExceeded)
          throw new B.BackendSpawnFailed(OUTPUT_LINE_LIMIT_REASON, { cause: error });
        if (cursor !== null && rejected_exclude_turns(error))
          throw new B.BackendSpawnFailed(RESUME_OPTION_UNSUPPORTED_REASON, { cause: error });
        if (error instanceof CodexAppServerError)
          throw new B.SessionLoadFailed(await this.with_standard_error(text(error)), {
            cause: error,
          });
        throw error;
      }
      if (cursor !== null && response.thread.id !== cursor)
        throw new B.SessionLoadFailed(
          `codex was asked to resume thread ${JSON.stringify(cursor)} and answered with thread ${JSON.stringify(response.thread.id)}, so this conversation's memory is not what came back`,
        );
      if (session && response.thread.path !== session.path)
        throw new B.SessionContinuityFailed(
          'Codex did not resume the verified chat. No message was sent.',
        );
      if (this.asks_first) require_profile(response.active_profile);
      if (!resolved_start.model) {
        this.model = response.model ?? null;
        if (this.model) this.default_model_ids = [this.model];
      }
      this.thread_id = response.thread.id;
      this.thread_is_ephemeral = response.thread.ephemeral;
      if (cursor === null)
        await this.sink.report(
          null,
          new B.VendorSessionCursorRebound({ vendor_session_cursor: response.thread.id }),
        );
      await this.publish_catalog();
      await session?.commit?.();
      this.coordinator.start();
      options.notice?.delivered();
    } catch (error) {
      await this.coordinator.close();
      try {
        await this.client.stop();
      } catch (cleanup) {
        // The caller stops a failed child again, so a fixed cause outranks this cleanup failure.
        if (read_safe_backend_failure(text(error)) === null) throw cleanup;
      } finally {
        await session?.discard?.();
      }
      throw error;
    }
  }
  /**
   * Codex refuses an entry of the other kind than the one in the file, and names it. The person can
   * have changed that server since the last look, and it must not stop the start.
   */
  private async request_without<Result>(
    old_copies: Map<string, OldCopyOff['kind']>,
    config: object,
    request: (config: object) => Promise<Result>,
  ): Promise<Result> {
    for (let changed = 0; old_copies.size; changed++) {
      const mcp_servers = Object.fromEntries(
        [...old_copies].map(([name, kind]) => [
          name,
          { ...(kind === 'local' ? { command: 'true' } : { url: OFF_ADDRESS }), enabled: false },
        ]),
      );
      try {
        return await request({ ...config, mcp_servers });
      } catch (error) {
        const why = error instanceof CodexAppServerError ? text(error) : '';
        const name = [...old_copies.keys()].find(
          (name) =>
            why.includes(`\`mcp_servers.${name}\``) ||
            why.includes(`\`mcp_servers.${JSON.stringify(name)}\``),
        );
        if (name === undefined) throw error;
        if (changed < old_copies.size)
          old_copies.set(name, old_copies.get(name) === 'local' ? 'remote' : 'local');
        else old_copies.clear();
      }
    }
    return await request(config);
  }
  private set_turn(turn: TurnInFlight | null): void {
    this.turn = turn;
    this.background_commands.set_turn_active(turn !== null);
  }
  async write_prompt(
    token: B.TurnToken,
    content: MessageContent,
    options: PromptOptions,
  ): Promise<B.BackendPromptAccepted> {
    // A child that ended while idle cannot take this prompt, so the core replaces it now.
    if (!this.client.is_alive) {
      const reason = this.client.end_reason ?? 'the codex process ended';
      throw new B.NeedsRebind(
        this.client.ended_by_output_line_limit
          ? OUTPUT_LINE_LIMIT_REASON
          : `this child's wire has already failed: ${reason}`,
        { failed_child_recovery: true },
      );
    }
    let thread_id: string;
    try {
      thread_id = this.bound_thread();
    } catch (error) {
      throw new B.PromptWriteRefused(text(error));
    }
    const { model, reasoning_effort: effort } = options.selection_change ?? {
      model: this.model,
      reasoning_effort: this.reasoning_effort,
    };
    const turn = new TurnInFlight(token, this.stderr_next_turn, this.login_generation());
    this.set_turn(turn);
    let invocation: CatalogInvocation | null;
    let native: boolean;
    let parameters: Record<string, unknown> = {};
    try {
      invocation =
        (options.sender_message_count ?? 1) === 1
          ? this.catalog_invocation(options.sender_content)
          : null;
      native = invocation?.kind === K.command;
      if (native && invocation !== null) {
        const command = invocation.name.split('_')[0]!;
        if (options.sender_content.length !== 1)
          throw new B.PromptWriteRefused(`/${command} cannot carry attachments`);
        if (options.selection_change !== null)
          throw new B.PromptWriteRefused(`/${command} cannot change the model or reasoning effort`);
        if (invocation.name.startsWith('goal_') && this.thread_is_ephemeral)
          throw new B.PromptWriteRefused('Codex goals are unavailable on an ephemeral thread');
        turn.kind =
          invocation.name === 'compact'
            ? 'compact'
            : invocation.name.startsWith('goal_')
              ? 'goal'
              : 'review';
      } else {
        content = sender_labeled_composed_message_content(
          content,
          options.sender_content,
          options.sender_label,
        );
        parameters = wire({
          threadId: thread_id,
          input: this.turn_input(content, invocation),
          clientUserMessageId: randomUUID(),
          model,
          ...turn_access(this.resolved_start),
        });
      }
    } catch (error) {
      // No native request starts until all prompt preparation succeeds.
      if (this.turn === turn) this.set_turn(null);
      throw error instanceof B.PromptWriteRefused
        ? error
        : new B.PromptWriteRefused(text(error), { cause: error });
    }
    try {
      turn.turn_id = native
        ? await this.start_native(thread_id, invocation!, turn)
        : await this.start_turn(parameters, turn, effort);
    } catch (error) {
      if (
        error instanceof B.PromptWriteFailed ||
        error instanceof B.PromptWriteRefused ||
        error instanceof B.BackendPromptRejected
      ) {
        if (this.turn === turn) this.set_turn(null);
      }
      throw error;
    }
    if (!native) {
      this.model = model;
      this.reasoning_effort = effort;
    }
    return new B.BackendPromptAccepted({
      composed_content_delivered: !native,
      agent_acceptance_proven: true,
    });
  }
  async steer(
    token: B.TurnToken,
    content: MessageContent,
    options: { sender_content?: MessageContent | null; sender_label: string; message_id?: string },
  ): Promise<B.BackendSteerOutcome> {
    const turn = this.turn;
    const refused = (refusal_reason: R, refusal_detail: string | null = null) =>
      new B.BackendSteerRefused({ refusal_reason, refusal_detail });
    if (turn === null) return refused(R.no_running_turn_to_steer_into);
    if (!same_turn(turn.token, token)) return refused(R.running_turn_changed_before_steer);
    if (turn.kind !== 'ordinary') return refused(R.running_turn_cannot_accept_steer);
    if (turn.turn_id === null) return refused(R.no_running_turn_to_steer_into);
    const native = turn.turn_id;
    const sender = options.sender_content ?? content;
    let invocation: CatalogInvocation | null;
    try {
      invocation = this.catalog_invocation(sender);
    } catch (error) {
      if (error instanceof B.PromptWriteFailed) return refused(R.message_cannot_be_steered);
      throw error;
    }
    if (invocation?.kind === K.command) return refused(R.command_cannot_join_running_turn);
    let thread: string;
    try {
      thread = this.bound_thread();
    } catch (error) {
      if (error instanceof B.PromptWriteFailed)
        return refused(R.write_to_backend_failed, text(error));
      throw error;
    }
    const message_id = options.message_id ?? randomUUID();
    let parameters: Record<string, unknown>;
    try {
      parameters = {
        threadId: thread,
        expectedTurnId: native,
        clientUserMessageId: message_id,
        input: this.turn_input(
          sender_labeled_composed_message_content(content, sender, options.sender_label),
        ),
      };
    } catch (error) {
      if (
        error instanceof B.PromptWriteFailed ||
        error instanceof P.CodexProtocolError ||
        error instanceof ComposedMessageDoesNotContainSenderContent
      )
        return refused(R.message_cannot_be_steered);
      throw error;
    }
    let result: unknown;
    // Codex can read the message before it answers the request.
    turn.unread_steers?.add(message_id);
    try {
      result = await this.client.request('turn/steer', parameters, {
        poison_wire_on_timeout: false,
      });
    } catch (error) {
      if (error instanceof CodexWireFailed && error.request_may_have_been_written)
        return new B.BackendSteerUncertain();
      turn.unread_steers?.delete(message_id);
      if (error instanceof CodexRequestRejected)
        return refused(steer_rejection_reason(error), text(error));
      if (error instanceof CodexWireFailed) return refused(R.write_to_backend_failed, text(error));
      throw error;
    }
    try {
      if (P.TurnSteerResponse.read(result).turnId !== native) return new B.BackendSteerUncertain();
    } catch (error) {
      if (error instanceof P.CodexProtocolError) return new B.BackendSteerUncertain();
      throw error;
    }
    return new B.BackendSteerAccepted({ composed_content_delivered: true });
  }
  async cancel_running_turn(): Promise<void | B.UnreadSteers> {
    const turn = this.turn;
    if (turn === null) return { unread_steers: [] };
    let id = turn.interrupt_turn_id ?? turn.turn_id;
    if (id === null && turn.awaiting_start_response) {
      const started = await observe_promise(
        turn.started.promise,
        CANCEL_SETTLING_TIMEOUT_SECONDS * 1000,
      );
      if (!started.completed)
        throw new B.PromptWriteFailed('codex start remains unknown during cancellation');
      id = started.value;
    }
    if (id === null) return;
    try {
      await this.client.request('turn/interrupt', { threadId: this.bound_thread(), turnId: id });
    } catch (error) {
      if (error instanceof CodexAppServerError)
        throw new B.PromptWriteFailed(text(error), { cause: error });
      throw error;
    }
    if (
      !(await observe_promise(turn.ended.promise, CANCEL_SETTLING_TIMEOUT_SECONDS * 1000)).completed
    ) {
      console.warn(
        `conversation ${this.resolved_start.conversation_id}: codex took the interrupt but never said the turn ended`,
      );
      return;
    }
    // An interrupt drops what Codex holds unread, and nothing follows the end of the turn.
    if (this.repeats_message_ids && turn.unread_steers !== null)
      return { unread_steers: [...turn.unread_steers] };
  }
  async answer_permission_ask(
    ask_id: string,
    option_id: string,
    _options?: { answer_id?: string | null; turn_token?: B.TurnToken | null },
  ): Promise<AnswerFate> {
    const turn = this.turn;
    const parked = turn?.parked_asks.get(ask_id);
    if (turn === null || parked === undefined) throw new B.PermissionAnswerWriteFailed(ask_id);
    turn.parked_asks.delete(ask_id);
    let answer: Record<string, unknown>;
    try {
      answer = approval_answer(parked.method, option_id);
    } catch (error) {
      turn.parked_asks.set(ask_id, parked);
      if (error instanceof P.CodexProtocolError)
        throw new B.PermissionAnswerWriteFailed(
          `${JSON.stringify(option_id)} is not an answer codex offers`,
        );
      throw error;
    }
    try {
      await this.client.respond(parked.request_id, answer);
    } catch (error) {
      turn.parked_asks.set(ask_id, parked);
      if (error instanceof CodexAppServerError)
        throw new B.PermissionAnswerWriteFailed(text(error), { cause: error });
      throw error;
    }
    return AnswerFate.applied;
  }
  async answer_user_input(
    request_id: string,
    answers: readonly UserInputAnswer[],
    _options?: { answer_id?: string | null; turn_token?: B.TurnToken | null },
  ): Promise<AnswerFate> {
    const turn = this.turn;
    const parked = turn?.parked_user_inputs.get(request_id);
    if (turn === null || parked === undefined) throw new B.UserInputAnswerWriteFailed(request_id);
    const prepared = answer_file_references(
      answers,
      this.message_files,
      this.resolved_start.conversation_id,
    );
    turn.parked_user_inputs.delete(request_id);
    let answer: Record<string, unknown>;
    try {
      answer = user_input_answer(prepared);
    } catch (error) {
      turn.parked_user_inputs.set(request_id, parked);
      if (error instanceof P.CodexProtocolError)
        throw new B.UserInputAnswerWriteFailed(
          `${JSON.stringify(request_id)} has an answer Codex does not accept`,
        );
      throw error;
    }
    try {
      await this.client.respond(parked.request_id, answer);
    } catch (error) {
      turn.parked_user_inputs.set(request_id, parked);
      if (error instanceof CodexAppServerError)
        throw new B.UserInputAnswerWriteFailed(text(error), { cause: error });
      throw error;
    }
    return AnswerFate.applied;
  }
  /** Codex questions carry no decline, so a decline is refused. */
  async decline_user_input(request_id: string): Promise<AnswerFate> {
    throw new B.UserInputAnswerWriteFailed(request_id);
  }
  async withdraw_delivery(): Promise<boolean> {
    return true;
  }
  detach(options?: StopOptions): Promise<void> {
    return this.stop(options);
  }
  stop(options?: StopOptions): Promise<void> {
    const task = this.stop_owned(options);
    this.stop_operations.add(task);
    void task.finally(() => this.stop_operations.delete(task)).catch(() => {});
    return options
      ? observe_shutdown(task, options, 'Codex adapter stop exceeded its deadline')
      : task;
  }
  async settled(): Promise<void> {
    while (this.stop_operations.size) await Promise.allSettled([...this.stop_operations]);
    await this.client.settled?.();
  }
  private async stop_owned(options?: StopOptions): Promise<void> {
    this.background_commands.clear();
    this.agent_turn_cancel.abort();
    try {
      await this.coordinator.close();
      const turn = this.turn;
      this.set_turn(null);
      if (turn !== null)
        await observe_promise(this.settle_asks(turn), ASK_WITHDRAWAL_TIMEOUT_SECONDS * 1000);
    } finally {
      await this.client.stop(options);
      if (this.asks_first) await this.remove_placeholders();
    }
  }
  private async remove_placeholders(): Promise<void> {
    try {
      await remove_sandbox_placeholders(this.resolved_start.workspace_folder);
    } catch (error) {
      console.error('the empty files of a sandbox could not be removed', error);
    }
  }
  private async publish_catalog(): Promise<void> {
    const task = this.catalog_publish.then(async () => {
      if (this.coordinator.closed) return;
      const metadata_apps = [...this.coordinator.metadata.values()]
        .map(([, app]) => app)
        .filter((app): app is P.ConnectorMetadata => app !== null);
      const metadata_by_id = new Map(metadata_apps.map((app) => [app.id, app]));
      const installed_apps = (this.coordinator.installed?.apps ?? []).filter(
        (app) => app.enabled && app.callable,
      );
      record_observed_runtime_tools(
        'Codex',
        installed_apps.map((app) => ({
          program: 'Codex',
          account: 'ChatGPT',
          name: metadata_by_id.get(app.id)?.name ?? app.runtimeName ?? app.id,
          kind: 'account_tool' as const,
        })),
      );
      const snapshot = catalog_snapshot(
        this.coordinator.skills,
        this.coordinator.installed,
        metadata_apps,
        this.coordinator.plugins,
      );
      if (isDeepStrictEqual(snapshot.entries, this.published_catalog)) {
        this.catalog = snapshot;
        return;
      }
      await this.sink.report(
        null,
        new B.ComposerCatalogReported({ composer_catalog: snapshot.entries }),
      );
      // Admission can finish after close. Do not adopt that retired publication locally.
      if (this.coordinator.closed) return;
      this.catalog = snapshot;
      this.published_catalog = snapshot.entries;
    });
    this.catalog_publish = task.catch(() => {});
    await task;
  }
  private async catalog_request(
    method: string,
    parameters: Record<string, unknown>,
  ): Promise<unknown> {
    return this.client.request(method, parameters, {
      poison_wire_on_timeout: false,
      timeout_seconds: CATALOG_REQUEST_TIMEOUT_SECONDS,
    });
  }
  private catalog_invocation(content: MessageContent): CatalogInvocation | null {
    const first = content[0];
    if (!(first instanceof MessageText)) return null;
    const match = /^([^\s]+)(?:\s+(.*))?$/s.exec(first.text);
    if (match === null) return null;
    const token = match[1]!;
    if (token === '/compact') {
      if (first.text.trimEnd() === '/compact')
        return { kind: K.command, name: 'compact', path: null };
      throw new B.PromptWriteFailed('/compact does not take arguments');
    }
    if (token === '/review')
      return { kind: K.command, name: 'review', path: first.text.slice('/review'.length).trim() };
    if (token === '/goal') return goal_invocation(first.text);
    const invocation = this.catalog.resolve(token);
    if (invocation === null && (token.startsWith('$') || token.startsWith('@')))
      throw new B.PromptWriteFailed(
        `${JSON.stringify(token)} is not in the current Codex catalogue`,
      );
    return invocation;
  }
  private turn_input(
    content: MessageContent,
    invocation: CatalogInvocation | null = null,
  ): P.UserInput[] {
    const input: P.UserInput[] = [];
    for (const piece of content) {
      if (piece instanceof MessageText) input.push({ type: 'text', text: piece.text });
      else if (piece instanceof MessageImage)
        input.push({ type: 'localImage', path: this.kept_path(piece.stored_file_id) });
      else if (piece instanceof MessageFile)
        input.push({
          type: 'text',
          text: `Attached file "${piece.file_name}" (${piece.media_type}, ${piece.byte_count} bytes) is available at ${this.kept_path(piece.stored_file_id)}.`,
        });
    }
    if (invocation?.kind === K.skill)
      input.push({ type: 'skill', name: invocation.name, path: invocation.path ?? '' });
    else if (invocation?.kind === K.app || invocation?.kind === K.plugin)
      input.push({ type: 'mention', name: invocation.name, path: invocation.path ?? '' });
    return input;
  }
  private kept_path(id: string): string {
    try {
      return this.message_files.path_of(this.resolved_start.conversation_id, id);
    } catch (error) {
      if (error instanceof MessageFileMissing)
        throw new B.PromptWriteFailed(`${id} is not there: ${text(error)}`, { cause: error });
      throw error;
    }
  }
  private async start_turn(
    parameters: Record<string, unknown>,
    turn: TurnInFlight,
    effort: string | null,
  ): Promise<string> {
    turn.awaiting_start_response = true;
    let result: unknown;
    try {
      const answer = await this.client.begin_request('turn/start', { ...parameters, effort });
      result = await this.client.finish_request('turn/start', answer);
    } catch (error) {
      if (error instanceof CodexRequestRejected) {
        if (turn.pending_notifications.length || turn.pending_requests.length)
          throw new B.PromptWriteFailed(
            `codex rejected start after provisional activity: ${text(error)}`,
            { cause: error },
          );
        throw new B.BackendPromptRejected(text(error), { cause: error });
      }
      if (error instanceof CodexAppServerError) throw prompt_write_error(error);
      throw error;
    }
    let id: string;
    try {
      id = P.TurnStartResponse.read(result).turn.id;
    } catch (error) {
      if (error instanceof P.CodexProtocolError)
        throw new B.PromptWriteFailed(
          `codex returned an invalid turn/start response: ${text(error)}`,
          { cause: error },
        );
      throw error;
    }
    turn.turn_id = id;
    turn.interrupt_turn_id = id;
    turn.awaiting_start_response = false;
    turn.started.resolve(id);
    const notifications = turn.pending_notifications;
    turn.pending_notifications = [];
    for (const [method, value] of notifications) await this.on_notification(method, value);
    const requests = turn.pending_requests;
    turn.pending_requests = [];
    for (const [method, request, value] of requests)
      await this.on_server_request(method, request, value);
    return id;
  }
  private async start_native(
    thread_id: string,
    invocation: CatalogInvocation,
    turn: TurnInFlight,
  ): Promise<string | null> {
    if (invocation.name.startsWith('goal_')) {
      await this.run_goal(thread_id, invocation, turn);
      return null;
    }
    const compact = invocation.name === 'compact';
    const method = compact ? 'thread/compact/start' : 'review/start';
    const parameters = compact
      ? { threadId: thread_id }
      : {
          threadId: thread_id,
          delivery: 'inline',
          target: invocation.path
            ? { type: 'custom', instructions: invocation.path }
            : { type: 'uncommittedChanges' },
        };
    let answer: Awaited<ReturnType<CodexClient['begin_request']>>;
    try {
      answer = await this.client.begin_request(method, parameters);
    } catch (error) {
      if (error instanceof CodexAppServerError) throw prompt_write_error(error);
      throw error;
    }
    const accepted = this.client.finish_request(method, answer);
    // Suppress an early rejection until the race selects the operation's acceptance path.
    void accepted.catch(() => {});
    await Promise.race([
      accepted.then(
        () => undefined,
        () => undefined,
      ),
      turn.started.promise,
    ]);
    if (turn.started.settled) {
      if (compact) void accepted.catch(() => {});
      else
        void accepted
          .then((result) =>
            this.bind_review_parent(turn, P.ReviewStartResponse.read(result).turn.id),
          )
          .catch((error) =>
            console.debug(
              `conversation ${this.resolved_start.conversation_id}: the review/start response identity call ended with ${text(error)}`,
            ),
          );
      return compact ? turn.started.value! : turn.turn_id;
    }
    try {
      const result = await accepted;
      if (compact) {
        P.ThreadCompactStartResponse.read(result);
        return turn.turn_id;
      }
      const id = P.ReviewStartResponse.read(result).turn.id;
      this.bind_review_parent(turn, id);
      return id;
    } catch (error) {
      if (error instanceof CodexAppServerError || error instanceof P.CodexProtocolError)
        throw new B.PromptWriteFailed(text(error), { cause: error });
      throw error;
    }
  }
  private bind_review_parent(turn: TurnInFlight, id: string): void {
    if (turn.turn_id !== null && turn.turn_id !== id)
      throw new CodexAppServerError(
        'review/start returned a turn id that did not match its lifecycle',
      );
    turn.turn_id = id;
    turn.interrupt_turn_id ??= id;
  }
  private async run_goal(
    thread_id: string,
    invocation: CatalogInvocation,
    turn: TurnInFlight,
  ): Promise<void> {
    let message: string;
    try {
      if (invocation.name === 'goal_get')
        message = goal_inspection_message(
          P.ThreadGoalGetResponse.read(
            await this.client.request('thread/goal/get', { threadId: thread_id }),
          ).goal,
        );
      else if (invocation.name === 'goal_set')
        message = `Goal set: ${P.ThreadGoalSetResponse.read(await this.client.request('thread/goal/set', wire({ threadId: thread_id, objective: invocation.path, status: 'active' }))).goal.objective}`;
      else
        message = P.ThreadGoalClearResponse.read(
          await this.client.request('thread/goal/clear', { threadId: thread_id }),
        ).cleared
          ? 'Goal cleared.'
          : 'No goal was set.';
    } catch (error) {
      if (error instanceof CodexAppServerError) throw prompt_write_error(error);
      if (error instanceof P.CodexProtocolError)
        throw new B.PromptWriteFailed(text(error), { cause: error });
      throw error;
    }
    await this.sink.report(turn.token, new B.CommandReplyReported({ reply_text: message }));
    if (this.turn === turn) this.set_turn(null);
    await this.sink.report(
      turn.token,
      new B.TurnEnded({
        ending: E.completed,
        child_disposition: this.client.is_alive ? 'reusable' : 'broken',
      }),
    );
    turn.ended.resolve();
  }
  /** Codex states a startup failure on standard error, so the failure keeps its tail. */
  private async with_standard_error(why: string): Promise<string> {
    await this.client.settle_standard_error();
    const tail = this.client.standard_error_tail()?.trim();
    if (!tail) return why;
    return `${why}: ${Array.from(tail).slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS).join('')}`;
  }
  private bound_thread(): string {
    if (this.thread_id === null || !this.client.is_alive)
      throw new B.PromptWriteFailed('this child has no live bound thread');
    return this.thread_id;
  }
  private turn_for(id: string): TurnInFlight | null {
    const turn = this.turn;
    if (turn === null) return null;
    if (turn.turn_id === id) return turn;
    if (turn.kind === 'review' && turn.turn_id === null && turn.interrupt_turn_id !== id) {
      turn.turn_id = id;
      turn.interrupt_turn_id ??= id;
      return turn;
    }
    return null;
  }
  private async end_turn(
    turn: TurnInFlight,
    ending: E,
    summary: string | null,
    error: P.TurnError | null = null,
  ): Promise<void> {
    if (this.turn !== turn) return;
    if (ending === E.failed) await this.client.settle_standard_error();
    for (const [id, command] of this.commands)
      if (command.turn_id === turn.turn_id)
        await this.start_background(id, command.description, command.process_id);
    this.set_turn(null);
    this.stderr_next_turn = this.client.standard_error_bytes_so_far();
    await this.complete_messages(turn);
    await this.settle_asks(turn);
    const history_refused =
      this.first_turn &&
      ending === E.failed &&
      !!this.resolved_start.previous_account_id &&
      /invalid_encrypted_content|encrypted content could not be (?:verified|decrypted)/i.test(
        error?.message ?? summary ?? '',
      );
    this.first_turn = false;
    if (history_refused) summary = account_history_refusal();
    else if (ending === E.failed) summary = this.read_login_failure(turn, summary);
    else if (
      ending === E.completed &&
      same_generation(turn.login_generation_at_start, this.login_generation())
    )
      this.rejection.forget(turn.login_generation_at_start);
    await this.sink.report(
      turn.token,
      new B.TurnEnded({
        ending,
        error_summary: summary,
        account_history_refused: history_refused,
        standard_error_tail: ending === E.failed ? this.client.standard_error_tail() : null,
        child_disposition: this.client.is_alive ? 'reusable' : 'broken',
        model_not_found: error?.codexErrorInfo === 'modelNotFound',
        account_limit: codex_account_limit(error, new Date()),
        sign_in_needed: error?.codexErrorInfo === 'unauthorized',
      }),
    );
    turn.ended.resolve();
  }
  private login_generation(): CodexLoginGeneration | null {
    return read_stored_codex_login(this.home).generation;
  }
  private read_login_failure(turn: TurnInFlight, summary: string | null): string | null {
    const { home_sign_in } = this.launch;
    if (home_sign_in !== undefined)
      return home_sign_in.state === 'signed_out' ? HOME_SIGN_IN_NEEDED : summary;
    const reading = read_a_failed_turn({
      error_summary: summary,
      standard_error_this_turn: this.client.standard_error_since(turn.standard_error_from_byte),
    });
    if (
      reading === CodexAuthReading.login_is_rejected &&
      same_generation(turn.login_generation_at_start, this.login_generation())
    )
      this.rejection.remember(turn.login_generation_at_start);
    return error_summary_for(reading, summary);
  }
  private async complete_messages(turn: TurnInFlight): Promise<void> {
    for (const texts of turn.agent_message_texts.values())
      if (texts.length)
        await this.sink.report(
          turn.token,
          new B.AgentMessageCompleted({ content: text_message_content(texts.join('')) }),
        );
    turn.agent_message_texts.clear();
  }
  private async settle_asks(turn: TurnInFlight): Promise<void> {
    for (const ask of turn.parked_asks.values())
      await this.quiet_response(ask.request_id, approval_answer(ask.method, 'decline'));
    turn.parked_asks.clear();
    for (const ask of turn.parked_user_inputs.values())
      await this.quiet_response(ask.request_id, user_input_answer([]));
    turn.parked_user_inputs.clear();
  }
  private async quiet_response(id: unknown, response: Record<string, unknown>): Promise<void> {
    try {
      await this.client.respond(id, response);
    } catch (error) {
      if (!(error instanceof CodexAppServerError || error instanceof P.CodexProtocolError))
        throw error;
    }
  }
  private async start_background(
    id: string,
    description: string,
    process_id?: string | null,
  ): Promise<void> {
    if (this.background_tasks.has(id)) return;
    this.background_tasks.add(id);
    if (process_id && worker_ticket_id(this.resolved_start) !== null) {
      this.background_commands.watch(id, async () => {
        let terminated = false;
        try {
          const reply = await this.client.request(
            'thread/backgroundTerminals/terminate',
            { threadId: this.bound_thread(), processId: process_id },
            { poison_wire_on_timeout: false },
          );
          terminated = P.ThreadBackgroundTerminalsTerminateResponse.read(reply).terminated;
          if (!terminated) throw new Error('Codex did not confirm the command stop');
        } finally {
          if (terminated) {
            this.commands.delete(id);
            await this.end_background(id, 'timed_out');
          } else if (!this.commands.has(id)) {
            await this.end_background(id, 'failed');
          }
        }
      });
    }
    await this.sink.report(
      null,
      new B.BackgroundTaskStarted({
        task_id: id,
        task_description: description,
      }),
    );
  }
  private async end_background(id: string, status: string): Promise<void> {
    if (!this.background_tasks.delete(id)) return;
    await this.sink.report(
      null,
      new B.BackgroundTaskEnded({
        task_id: id,
        task_status: this.background_commands.finish(
          id,
          status === 'errored' || status === 'notFound' ? 'failed' : status,
        ),
      }),
    );
  }
  private async take_background(
    method: string,
    notification: P.ConsumedNotification,
  ): Promise<void> {
    if (method === 'thread/started') {
      const value = notification as P.ThreadStartedNotification;
      if (this.thread_id !== null && value.thread.parentThreadId === this.thread_id)
        this.child_threads.add(value.thread.id);
      return;
    }
    if (method === 'turn/completed') {
      const value = notification as P.TurnCompletedNotification;
      if (this.child_threads.has(value.threadId) && value.turn.status !== 'inProgress')
        await this.end_background(`agent:${value.threadId}`, value.turn.status);
      return;
    }
    if (method === 'turn/started') {
      const value = notification as P.TurnStartedNotification;
      if (this.child_threads.has(value.threadId))
        await this.start_background(`agent:${value.threadId}`, 'Codex sub-agent');
      return;
    }
    if (method !== 'item/started' && method !== 'item/completed') return;
    const value = notification as P.ItemNotification;
    if (value.threadId !== this.thread_id) return;
    const item = value.item;
    if (item.type === 'subAgentActivity') {
      // The completion frame repeats the action, not the agent's current state.
      if (method !== 'item/started') return;
      const activity = item as P.SubAgentActivityThreadItem;
      this.child_threads.add(activity.agentThreadId);
      if (activity.kind === 'started' || activity.kind === 'interacted')
        await this.start_background(`agent:${activity.agentThreadId}`, 'Codex sub-agent');
      else await this.end_background(`agent:${activity.agentThreadId}`, activity.kind);
    } else if (item.type === 'collabAgentToolCall') {
      const call = item as P.CollabAgentToolCallThreadItem;
      if (call.senderThreadId !== this.thread_id) return;
      for (const id of call.receiverThreadIds) {
        const state = call.agentsStates[id]?.status;
        if (['spawnAgent', 'resumeAgent', 'sendInput', 'followupTask'].includes(call.tool))
          this.child_threads.add(id);
        if (!this.child_threads.has(id)) continue;
        if (state === 'running' || state === 'pendingInit')
          await this.start_background(`agent:${id}`, call.prompt ?? 'Codex sub-agent');
        else if (state !== undefined) await this.end_background(`agent:${id}`, state);
      }
    } else if (item.type === 'commandExecution') {
      const command = item as P.CommandExecutionThreadItem;
      const id = `command:${command.id}`;
      if (command.status === 'inProgress') {
        this.commands.set(id, {
          turn_id: value.turnId,
          description: command.command,
          process_id: command.processId,
        });
        if (this.turn_for(value.turnId) === null)
          await this.start_background(id, command.command, command.processId);
      } else {
        this.commands.delete(id);
        // Codex can send failed before its terminate reply, and waiting here would block that
        // reply on the same reader.
        if (command.status === 'failed' && this.background_commands.stopping(id)) return;
        await this.end_background(id, command.status);
      }
    }
  }
  private async on_notification(
    method: string,
    notification: P.ConsumedNotification,
  ): Promise<void> {
    const thread = 'threadId' in notification ? notification.threadId : null;
    if (thread !== null && thread !== this.thread_id) {
      await this.take_background(method, notification);
      return;
    }
    const current = this.turn;
    if (current !== null && current.awaiting_start_response && thread !== null) {
      current.pending_notifications.push([method, notification]);
      return;
    }
    await this.take_background(method, notification);
    switch (method) {
      case 'turn/started': {
        const value = notification as P.TurnStartedNotification;
        if (this.turn === null && !this.agent_turn_cancel.signal.aborted) {
          // The native turn is already running while Regular Staff admits it.
          this.background_commands.set_turn_active(true);
          try {
            const token = await this.sink.start_agent_turn?.(
              'Codex started a turn without a prompt from Regular Staff',
              this.agent_turn_cancel.signal,
            );
            if (
              token !== null &&
              token !== undefined &&
              !this.agent_turn_cancel.signal.aborted &&
              this.turn === null
            )
              this.set_turn(
                new TurnInFlight(
                  token,
                  this.client.standard_error_bytes_so_far(),
                  this.login_generation(),
                ),
              );
          } finally {
            if (this.turn === null) this.background_commands.set_turn_active(false);
          }
        }
        const turn = this.turn;
        if (turn === null || value.threadId !== this.thread_id) return;
        if (turn.kind === 'review') turn.interrupt_turn_id = value.turn.id;
        else if (turn.turn_id === null) {
          turn.turn_id = value.turn.id;
          turn.interrupt_turn_id = value.turn.id;
        } else return;
        turn.started.resolve(value.turn.id);
        return;
      }
      case 'turn/completed': {
        const value = notification as P.TurnCompletedNotification;
        const turn = this.turn_for(value.turn.id);
        if (turn === null || value.turn.status === 'inProgress') return;
        const ending = value.turn.status;
        const summary =
          ending === E.failed
            ? value.turn.error === null
              ? normalized_failure_summary(turn.last_error_summary)
              : error_summary(value.turn.error)
            : null;
        await this.end_turn(turn, ending, summary, ending === E.failed ? value.turn.error : null);
        return;
      }
      case 'item/agentMessage/delta': {
        const value = notification as P.AgentMessageDeltaNotification;
        const turn = this.turn_for(value.turnId);
        if (turn === null) return;
        const texts = turn.agent_message_texts.get(value.itemId) ?? [];
        texts.push(value.delta);
        turn.agent_message_texts.set(value.itemId, texts);
        await this.sink.report(turn.token, new B.AgentMessageDelta({ text_delta: value.delta }));
        return;
      }
      case 'item/started': {
        const value = notification as P.ItemStartedNotification;
        const turn = this.turn_for(value.turnId);
        if (turn === null) return;
        if (value.item.type === 'userMessage') {
          const { clientId } = value.item as P.UserMessageThreadItem;
          if (clientId === null) {
            if (turn.unread_steers?.size) turn.unread_steers = null;
            return;
          }
          this.repeats_message_ids = true;
          turn.unread_steers?.delete(clientId);
          return;
        }
        if (value.item.type === 'reasoning') {
          await this.sink.report(turn.token, new B.ModelThinkingHappened());
          return;
        }
        if (value.item.type === 'fileChange') {
          const step = value.item as P.FileChangeThreadItem;
          turn.changed_files.set(step.id, changed_files(step));
        }
        const started = tool_call_started(value.item);
        if (started !== null)
          await this.sink.report(
            turn.token,
            new B.ToolCallStarted({
              tool_call_id: started.id,
              title: started.title,
              tool_kind: started.tool_kind,
              detail: started.detail,
            }),
          );
        return;
      }
      case 'item/completed': {
        const value = notification as P.ItemCompletedNotification;
        const turn = this.turn_for(value.turnId);
        if (turn === null) return;
        if (value.item.type === 'agentMessage') {
          const item = value.item as P.AgentMessageThreadItem;
          turn.agent_message_texts.delete(item.id);
          await this.sink.report(
            turn.token,
            new B.AgentMessageCompleted({ content: text_message_content(item.text) }),
          );
          return;
        }
        if (value.item.type === 'contextCompaction') {
          await this.sink.report(turn.token, new B.ContextCompacted());
          return;
        }
        const finished = tool_call_finished(value.item);
        if (finished !== null)
          await this.sink.report(
            turn.token,
            new B.ToolCallFinished({
              tool_call_id: finished.id,
              tool_call_status: finished.tool_call_status,
              detail: finished.detail,
            }),
          );
        return;
      }
      case 'item/commandExecution/outputDelta':
      case 'item/mcpToolCall/progress': {
        const value = notification as
          P.CommandExecutionOutputDeltaNotification | P.McpToolCallProgressNotification;
        const turn = this.turn_for(value.turnId);
        const detail = 'delta' in value ? value.delta : value.message;
        if ('delta' in value && detail)
          this.background_commands.progress(`command:${value.itemId}`);
        if (turn !== null && detail)
          await this.sink.report(
            turn.token,
            new B.ToolCallProgress({ tool_call_id: value.itemId, detail }),
          );
        return;
      }
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta': {
        const value = notification as P.ReasoningTextDeltaNotification;
        const turn = this.turn_for(value.turnId);
        if (turn !== null) await this.sink.report(turn.token, new B.ModelThinkingHappened());
        return;
      }
      case 'turn/plan/updated': {
        const value = notification as P.TurnPlanUpdatedNotification;
        const turn = this.turn_for(value.turnId);
        if (turn !== null)
          await this.sink.report(
            turn.token,
            new B.PlanUpdated({ entries: plan_entries(value.plan) }),
          );
        return;
      }
      case 'thread/tokenUsage/updated': {
        const value = notification as P.ThreadTokenUsageUpdatedNotification;
        const turn = this.turn_for(value.turnId);
        if (turn === null) return;
        const spent = value.tokenUsage.total;
        const current = value.tokenUsage.last?.inputTokens;
        await this.sink.report(
          turn.token,
          new B.TokenUsageReported({
            context_input_tokens:
              current !== undefined && Number.isSafeInteger(current) && current >= 0
                ? current
                : null,
            input_tokens: spent.inputTokens,
            output_tokens: spent.outputTokens,
            cached_input_tokens: spent.cachedInputTokens,
            cost_usd: null,
          }),
        );
        return;
      }
      case 'error': {
        const value = notification as P.ErrorNotification;
        const turn = this.turn_for(value.turnId);
        if (turn !== null && !value.willRetry) turn.last_error_summary = error_summary(value.error);
        return;
      }
      case 'skills/changed':
        this.coordinator.hint_skills();
        return;
      case 'app/list/updated':
        this.coordinator.hint_apps();
        return;
    }
  }
  private async on_server_request(
    method: string,
    request_id: unknown,
    params: P.HandledServerRequest,
  ): Promise<void> {
    if (params.threadId !== this.thread_id) {
      await this.client.respond_with_error(request_id, {
        code: -32600,
        message: 'request names another thread',
      });
      return;
    }
    const current = this.turn;
    if (current !== null && current.awaiting_start_response) {
      current.pending_requests.push([method, request_id, params]);
      return;
    }
    if (method === 'item/tool/requestUserInput') {
      await this.on_user_input(request_id, params as P.ToolRequestUserInputParams);
      return;
    }
    const ask = permission_ask(
      method,
      params,
      (item_id) => this.turn?.changed_files.get(item_id) ?? null,
    );
    if (ask === null) return;
    const turn = this.turn_for(ask.turn_id);
    if (turn === null) {
      await this.quiet_response(request_id, approval_answer(method, 'decline'));
      return;
    }
    const id = `${ask.turn_id}:${++this.asks_raised}`;
    turn.parked_asks.set(id, { request_id, method });
    await this.sink.report(
      turn.token,
      new B.PermissionAskRaised({
        ask: new B.BackendPermissionAsk({
          ask_id: id,
          title: ask.title,
          detail: ask.detail,
          reason: ask.reason,
          options: PERMISSION_ASK_OPTIONS,
        }),
      }),
    );
  }
  private async on_user_input(
    wire_id: unknown,
    params: P.ToolRequestUserInputParams,
  ): Promise<void> {
    const turn = this.turn_for(params.turnId);
    if (turn === null) {
      await this.quiet_response(wire_id, user_input_answer([]));
      return;
    }
    const id = `${params.turnId}:${params.itemId}`;
    let questions: ReturnType<typeof user_input_questions>;
    try {
      questions = user_input_questions(params.questions);
    } catch (error) {
      await this.sink.report(
        turn.token,
        new B.UserInputFailed({ request_id: id, detail: text(error) }),
      );
      await this.quiet_response(wire_id, user_input_answer([]));
      return;
    }
    turn.parked_user_inputs.set(id, { request_id: wire_id });
    await this.sink.report(
      turn.token,
      new B.UserInputRequested({
        request: new B.BackendUserInputRequest({ request_id: id, questions }),
      }),
    );
  }
  private async on_child_ended(): Promise<void> {
    this.background_commands.clear();
    this.agent_turn_cancel.abort();
    await this.coordinator.close();
    this.background_tasks.clear();
    this.commands.clear();
    this.child_threads.clear();
    await this.sink.report(null, new B.BackendStreamEnded());
    const turn = this.turn;
    if (turn === null) return;
    // The failed request owns an unacknowledged start. It is not an admitted turn ending.
    if (turn.awaiting_start_response) return;
    this.set_turn(null);
    turn.parked_asks.clear();
    turn.parked_user_inputs.clear();
    await this.complete_messages(turn);
    const line_limit = this.client.ended_by_output_line_limit === true;
    await this.sink.report(
      turn.token,
      new B.TurnEnded({
        ending: E.failed,
        error_summary: line_limit
          ? OUTPUT_LINE_LIMIT_REASON
          : this.read_login_failure(
              turn,
              this.client.end_reason ?? 'the codex process ended while the turn was running',
            ),
        standard_error_tail: line_limit ? null : this.client.standard_error_tail(),
        child_disposition: 'broken',
      }),
    );
    turn.ended.resolve();
  }
}
function goal_invocation(text: string): CatalogInvocation {
  const command = text.trimEnd();
  if (command === '/goal' || command === '/goal get')
    return { kind: K.command, name: 'goal_get', path: null };
  if (command === '/goal clear') return { kind: K.command, name: 'goal_clear', path: null };
  const prefix = '/goal set';
  if (
    command.startsWith(prefix) &&
    /\s/.test(command[prefix.length] ?? '') &&
    command.slice(prefix.length).trim()
  )
    return { kind: K.command, name: 'goal_set', path: command.slice(prefix.length).trim() };
  throw new B.PromptWriteFailed("/goal accepts no argument, 'get', 'set <objective>', or 'clear'");
}
function steer_rejection_reason(rejected: CodexRequestRejected): R {
  if (rejected.code === -32600 && rejected.rejection_message === 'no active turn to steer')
    return R.no_running_turn_to_steer_into;
  if (
    rejected.code === -32600 &&
    rejected.rejection_message.startsWith('expected active turn id `')
  )
    return R.running_turn_changed_before_steer;
  const data = rejected.data;
  if (
    data !== null &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    !(data instanceof JsonNumber) &&
    'codexErrorInfo' in data
  ) {
    const info = data.codexErrorInfo;
    if (
      info !== null &&
      typeof info === 'object' &&
      !Array.isArray(info) &&
      !(info instanceof JsonNumber) &&
      'activeTurnNotSteerable' in info &&
      info.activeTurnNotSteerable !== null &&
      typeof info.activeTurnNotSteerable === 'object' &&
      !Array.isArray(info.activeTurnNotSteerable) &&
      !(info.activeTurnNotSteerable instanceof JsonNumber)
    )
      return R.running_turn_cannot_accept_steer;
  }
  return R.backend_rejected_steer;
}
export function create_codex_backend_child_factory(
  launch: CodexChildLaunch,
  options: {
    child_processes: OwnedChildProcesses;
    remembered_login_rejection: CodexLoginRejectionMemory;
    worker_supervision: WorkerSupervisionRuntime;
    client_factory?: ClientFactory;
  },
): B.BackendChildFactory {
  const remembered_login_rejection = options.remembered_login_rejection;
  const factory: B.BackendChildFactory = (values) =>
    new CodexAppServerBackendChild({
      ...values,
      launch,
      child_processes: options.child_processes,
      remembered_login_rejection,
      worker_supervision: options.worker_supervision,
      client_factory: options.client_factory,
    });
  return Object.assign(factory, { can_overlap_checkout: true });
}
