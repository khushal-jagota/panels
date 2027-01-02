import {
  LAUNCH_TOKEN_ENVIRONMENT_NAME,
  UNIDENTIFIED_LAUNCH_TOKEN,
} from '../../../agent_identity/contracts.ts';
import { randomUUID } from 'node:crypto';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import { observe_promise } from '../../../core/promise_observer.ts';
import { record_observed_runtime_tools } from '../../../executor/machine/connections/observed_tools.ts';
import type { ObservedRuntimeTool } from '../../../connections/found_contracts.ts';
import type {
  EffortLevel,
  Options,
  SDKUserMessage,
  Settings,
} from '@anthropic-ai/claude-agent-sdk';
import { portable_history, relocate_output } from './portable_history.ts';
import * as B from '../../../conversation/backends/contracts.ts';
import type {
  ResolvedConversationStart,
  PromptDeliveryMode,
  AnswerFate,
} from '../../../conversation/contracts.ts';
import {
  ConversationAccess,
  PromptDeliveryRefusalReason as R,
  WorkspacePathPolicy,
} from '../../../conversation/contracts.ts';
import { ConversationTurnEnding } from '../../../conversation/events.ts';
import type { UserInputAnswer } from '../../../conversation/events.ts';
import { answer_file_references } from '../../../conversation/user_input_attachments.ts';
import {
  ComposedMessageDoesNotContainSenderContent,
  MessageText,
  MessageImage,
  MessageFile,
  sender_labeled_composed_message_content,
  message_content_starts_with_command,
} from '../../../conversation/message_content.ts';
import type { MessageContent } from '../../../conversation/message_content.ts';
import type { ConversationMessageFiles } from '../../../conversation/message_files.ts';
import {
  BackendCliIncompatible,
  ensure_cli_compatible,
} from '../../../conversation/backends/cli_compatibility.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
} from '../../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import {
  scratch_owner,
  worker_ticket_id,
} from '../../../worker_supervision/logic/worker_launch.ts';
import type { LocalChildIdentity } from '../../../conversation/local_child_contracts.ts';
import { session_models } from './model_catalog.ts';
import { claude_sdk_client } from './query.ts';
import type {
  ClaudeSdkClient,
  ClaudeSdkClientFactory,
  ClaudeSdkMessage,
  ClaudeSdkOptions,
} from './query_contracts.ts';
import {
  CLAUDE_CANCEL_QUEUED_TIMEOUT_SECONDS,
  CLAUDE_CANCEL_SETTLEMENT_TIMEOUT_SECONDS,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
} from './configuration.ts';
import {
  ClaudeEvents,
  composer_catalog,
  durable_session_id,
  record,
  validate_message,
  result_matches_background_task,
  is_background_result,
} from './events.ts';
import { ClaudeBackground } from './background.ts';
import { ClaudeAsks } from './asks.ts';
import { native_timer_hooks, timer_turn_reason } from './native_timers.ts';
import { system_notice } from './notices.ts';
import { claude_account_limit } from './account_limit.ts';
import {
  CLAUDE_CAPABILITIES,
  claude_selection_transition,
  is_live_reasoning_effort,
} from '../models.ts';
import type { SelectionChange } from '../../../conversation/logic/run_choice.ts';
import { Deferred } from '../../../core/deferred.ts';
import { TurnInFlight, same_turn, settle_parked_asks, stop_waiting_for_steers } from './turn.ts';
import {
  display_text,
  error_text,
  normalized_failure_summary,
  account_history_refusal,
} from '../../../conversation/backends/failure_summary.ts';

import type { HomeSignInOnMachine } from '../../core/executor.ts';
import { claude_key_settings, refused_key_words } from './home_sign_in.ts';
import { asks_first_note } from '../../../agent_access/allowed_commands.ts';
import { access_mode, asks_first_settings, missing_sandbox_tools } from './access.ts';
import type { ClaudeAccess } from './access.ts';

export interface ClaudeAgentSdkChildLaunch {
  claude_executable: string;
  staff_command?: boolean;
  environment_overrides?: readonly (readonly [string, string])[];
  home_sign_in?: HomeSignInOnMachine;
}
export function session_format(cursor: string): B.SavedSessionFormat {
  return {
    folder: 'projects',
    directories: [/^.+$/],
    matches: (file) => file === `${cursor}.jsonl`,
    session_id: (entry) => entry.sessionId,
    portable_history,
    relocate_output,
  };
}
interface ChildOptions {
  prepare_session?: B.PrepareSession;
  child_processes: OwnedChildProcesses;
  one_shot_children: OwnedOneShotChildren;
  worker_supervision: WorkerSupervisionRuntime;
  launch: ClaudeAgentSdkChildLaunch;
  resolved_start: ResolvedConversationStart;
  event_sink: B.BackendEventSink;
  message_files: ConversationMessageFiles;
  client_factory?: ClaudeSdkClientFactory;
}
interface PromptOptions {
  sender_label: string;
  sender_content: MessageContent;
  sender_message_count?: number;
  mode: PromptDeliveryMode;
  selection_change: SelectionChange | null;
  automatic_compaction?: boolean;
}
type UserContentBlock = Exclude<SDKUserMessage['message']['content'], string>[number];
type Base64ImageSource = Extract<
  Extract<UserContentBlock, { type: 'image' }>['source'],
  { type: 'base64' }
>;
/** Claude Code found no login at all in the folder of the account. */
const has_no_login = (message: Readonly<Record<string, unknown>>) =>
  typeof message.result === 'string' && message.result.startsWith('Not logged in');

export class ClaudeAgentSdkBackendChild implements B.BackendChild {
  private readonly launch: ClaudeAgentSdkChildLaunch;
  private resolved_start: ResolvedConversationStart;
  private readonly sink: B.BackendEventSink;
  private readonly prepare_session?: B.PrepareSession;
  private readonly message_files: ConversationMessageFiles;
  private readonly client_factory: ClaudeSdkClientFactory;
  private readonly child_processes: OwnedChildProcesses;
  private readonly one_shot_children: OwnedOneShotChildren;
  private readonly worker_supervision: WorkerSupervisionRuntime;
  private client: ClaudeSdkClient | null = null;
  private session_id: string | null = null;
  private resume_confirmed = false;
  default_model_ids?: string[];
  private session_model: string | null = null;
  private session_reasoning_effort: string | null = null;
  private turn: TurnInFlight | null = null;
  // A refused activation still names SDK work until its raw result arrives.
  private agent_turn_activation: {
    promise: Promise<void>;
    task_id: string;
    run_id: string | null;
  } | null = null;
  private refused_timer_command: { command_uuid: string; settled: Deferred<void> } | null = null;
  private last_ended_turn: TurnInFlight | null = null;
  private reader: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private readonly client_settlements = new Set<Promise<void>>();
  private reader_cancel: AbortController | null = null;
  private wire_broken = false;
  /** Claude sends this only when it changes, so it outlives a turn. */
  private rate_limit_info: Record<string, unknown> | null = null;
  private wire_failure: { why: string; cause: unknown } | null = null;
  private readonly standard_error: string[] = [];
  private available_command_names = new Set<string>();
  private readonly events: ClaudeEvents;
  private readonly background: ClaudeBackground;
  private readonly asks: ClaudeAsks;
  constructor(options: ChildOptions) {
    this.child_processes = options.child_processes;
    this.one_shot_children = options.one_shot_children;
    this.worker_supervision = options.worker_supervision;
    this.launch = options.launch;
    this.resolved_start = options.resolved_start;
    this.sink = options.event_sink;
    this.prepare_session = options.prepare_session;
    this.message_files = options.message_files;
    this.client_factory = options.client_factory ?? claude_sdk_client;
    this.events = new ClaudeEvents(this.sink);
    this.background = new ClaudeBackground(this.sink, (reason, id, run) =>
      this.activate_turn(reason, id, run, false),
    );
    this.asks = new ClaudeAsks(this.sink, () => this.turn);
  }
  async confirm_cli_compatible(): Promise<void> {
    try {
      await ensure_cli_compatible('claude', this.launch.claude_executable, {
        environment: Object.fromEntries(this.launch.environment_overrides ?? []),
        children: this.one_shot_children,
      });
    } catch (error) {
      if (error instanceof BackendCliIncompatible)
        throw new B.BackendSpawnFailed(error_text(error), { cause: error });
      throw error;
    }
  }
  async start(
    resolved_start: ResolvedConversationStart,
    options: Parameters<B.BackendChild['start']>[1],
  ): Promise<void> {
    if (this.client !== null || this.reader !== null)
      throw new B.BackendSpawnFailed('the previous Claude child still owns cleanup handles');
    this.stopping = null;
    this.wire_failure = null;
    if (resolved_start.workspace_path_policy === WorkspacePathPolicy.executor_default)
      throw new B.BackendSpawnFailed('executor workspace requires native resolution');
    this.resolved_start = resolved_start;
    const cursor = options.vendor_session_cursor;
    const session =
      cursor === null ? undefined : await this.prepare_session?.(cursor, session_format(cursor));
    const minted = cursor === null ? randomUUID() : null;
    const access = await this.access_now(resolved_start);
    const client = this.client_factory({
      ...this.options(
        resolved_start,
        access,
        session?.path ?? cursor,
        minted,
        options.notice?.text,
      ),
      ...(session?.commit ? { extraArgs: { 'allow-account-switch': null } } : {}),
    });
    this.wire_broken = true;
    this.client = client;
    try {
      await client.connect();
    } catch (error) {
      await session?.discard?.();
      const why = this.with_standard_error(error_text(error));
      this.break_wire(why, error);
      if (
        error instanceof Error &&
        'errorClass' in error &&
        error.errorClass === 'initialize_timeout'
      )
        throw new B.BackendInitializationTimeout(why, { cause: error });
      if (
        error instanceof BackendCliIncompatible ||
        (error instanceof Error && error.name === 'CLINotFoundError')
      )
        throw new B.BackendSpawnFailed(error_text(error), { cause: error });
      if (cursor !== null) throw new B.SessionLoadFailed(why, { cause: error });
      throw new B.BackendSpawnFailed(why, { cause: error });
    }
    this.wire_broken = false;
    this.wire_failure = null;
    this.session_id = cursor || minted;
    this.resume_confirmed = cursor === null;
    this.session_model = resolved_start.model;
    this.session_reasoning_effort = resolved_start.reasoning_effort;
    const cancel = new AbortController();
    this.reader_cancel = cancel;
    this.reader = this.read_stream(client, cancel.signal);
    void this.reader.catch(() => {});
    if (minted !== null)
      await this.sink.report(
        null,
        new B.VendorSessionCursorRebound({ vendor_session_cursor: minted }),
      );
    const info = await client.get_server_info();
    if (!resolved_start.model && Array.isArray(info?.models) && info.models.length) {
      const { default_model_id, models } = session_models(info.models);
      if (default_model_id) {
        this.session_model = default_model_id;
        this.default_model_ids = [
          default_model_id,
          ...models.filter((m) => m.resolved_model_id === default_model_id).map((m) => m.model_id),
        ];
      }
    }
    const catalog = composer_catalog(info);
    if (catalog !== null) {
      this.available_command_names = new Set(catalog.map((entry) => entry.display_text.slice(1)));
      await this.sink.report(null, new B.ComposerCatalogReported({ composer_catalog: catalog }));
    }
    await session?.commit?.();
    options.notice?.delivered();
  }
  private async access_now({ asks_first, mode }: B.ChangedAccess): Promise<ClaudeAccess> {
    if (!asks_first) return { asks_first: false };
    const environment = Object.fromEntries(this.launch.environment_overrides ?? []);
    return {
      asks_first,
      mode,
      staff_command: this.launch.staff_command,
      has_sandbox: (await missing_sandbox_tools(this.one_shot_children, environment)) === null,
    };
  }
  async change_access(access: B.ChangedAccess): Promise<void> {
    await this.connected_client().change_access(() => this.access_now(access));
  }
  private options(
    start: ResolvedConversationStart,
    access: ClaudeAccess,
    resume: string | null,
    sessionId: string | null,
    notice?: string,
  ): ClaudeSdkOptions {
    const environment = Object.fromEntries([
      ...(this.launch.environment_overrides ?? []),
      [LAUNCH_TOKEN_ENVIRONMENT_NAME, UNIDENTIFIED_LAUNCH_TOKEN],
      ...(start.role_materials?.identity_environment_variables ?? []),
    ]);
    const append = [notice, access.asks_first ? asks_first_note(this.launch.staff_command) : null]
      .filter(Boolean)
      .join('\n\n');
    const key_settings = claude_key_settings(this.launch.home_sign_in);
    return {
      child_processes: this.child_processes,
      one_shot_children: this.one_shot_children,
      worker_supervision: this.worker_supervision,
      conversation_id: start.conversation_id,
      worker_ticket_id: worker_ticket_id(start),
      scratch_owner: scratch_owner(start),
      custody_sink: this.sink,
      cwd: start.workspace_folder,
      pathToClaudeCodeExecutable: this.launch.claude_executable,
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        ...(append ? { append } : {}),
      },
      ...(start.model ? { model: start.model } : {}),
      ...(start.reasoning_effort === null
        ? {}
        : { effort: start.reasoning_effort as Options['effort'] }),
      // Native restrictions can still ask through canUseTool in bypass mode.
      permissionMode: start.access === ConversationAccess.full ? access_mode(access) : 'default',
      // A later change to full access needs it from the start.
      ...(access.asks_first ? { allowDangerouslySkipPermissions: true } : {}),
      ...(resume !== null ? { resume } : {}),
      ...(sessionId !== null ? { sessionId } : {}),
      env: environment,
      ...(access.asks_first || start.old_copies_off
        ? {
            settings: {
              ...(key_settings.settings as Settings | undefined),
              ...(access.asks_first
                ? asks_first_settings(
                    access.has_sandbox,
                    start.workspace_folder,
                    access.staff_command,
                  )
                : {}),
              ...(start.old_copies_off
                ? {
                    deniedMcpServers: start.old_copies_off.map(({ name }) => ({
                      serverName: name,
                    })),
                  }
                : {}),
            },
          }
        : key_settings),
      includePartialMessages: true,
      canUseTool: this.asks.can_use_tool,
      hooks: native_timer_hooks((timers_can_fire) => this.report_native_timers(timers_can_fire)),
      stderr: (line) => this.note_standard_error(line),
    };
  }
  /** A hook waits for this answer, so never make Claude wait on the core. */
  private report_native_timers(timers_can_fire: boolean): void {
    void this.sink
      .report(null, new B.NativeTimersReported({ timers_can_fire }))
      .catch((error: unknown) =>
        console.error(
          `conversation ${this.resolved_start.conversation_id}: Claude timer report failed`,
          error,
        ),
      );
  }
  /**
   * Regular Staff did not admit a timer turn, so the run must not go on unrecorded. Stop that command
   * only; a prompt queued behind it stays queued and waits for the stop to settle.
   */
  private async refuse_timer_command(command_uuid: string): Promise<void> {
    const refused = { command_uuid, settled: new Deferred<void>() };
    this.refused_timer_command = refused;
    await this.sink.report(
      null,
      new B.SystemNoticeReported({
        notice_text:
          'A timer that the agent scheduled fired, but Regular Staff did not start a turn for it, so Regular Staff stopped that run.',
      }),
    );
    try {
      await this.connected_client().interrupt_running_command();
    } catch (error) {
      this.break_wire(error_text(error), error);
    }
  }
  private settle_refused_timer_command(): void {
    this.refused_timer_command?.settled.resolve();
    this.refused_timer_command = null;
  }
  private connected_client(): ClaudeSdkClient {
    if (!this.client) throw new B.PromptWriteFailed('this child has no bound session');
    return this.client;
  }
  private require_live_wire(): void {
    if (this.wire_broken) {
      const failure = this.wire_failure;
      throw new B.NeedsRebind(
        failure === null
          ? "this child's wire has already failed"
          : `this child's wire has already failed: ${failure.why}`,
        { failed_child_recovery: true, cause: failure?.cause },
      );
    }
  }
  /** Keep the first reason the wire failed, so a later refusal can say why. */
  private break_wire(why: string, cause: unknown = null): void {
    this.wire_broken = true;
    this.agent_turn_activation = null;
    // No further frame can settle a refused timer run.
    this.settle_refused_timer_command();
    this.wire_failure ??= { why, cause };
  }
  /** The live effort this prompt applies, or null. The core asks `claude_selection_transition`
   * before it writes to this child; a caller that writes directly (the Mac runner, a replayed
   * prompt) meets the same rule here, against the session this child actually runs. */
  private effort_to_apply(options: PromptOptions): EffortLevel | null {
    const current = { model: this.session_model, reasoning_effort: this.session_reasoning_effort };
    const target = options.selection_change ?? current;
    const plan = claude_selection_transition({
      current,
      target,
      session_capabilities: CLAUDE_CAPABILITIES,
    });
    if (plan.type !== 'apply_on_next_turn')
      throw new B.NeedsRebind(
        `claude needs a fresh child for model ${JSON.stringify(target.model)} and reasoning effort ${JSON.stringify(target.reasoning_effort)}`,
      );
    const effort = target.reasoning_effort;
    return effort !== current.reasoning_effort &&
      effort !== null &&
      is_live_reasoning_effort(effort)
      ? effort
      : null;
  }
  private async apply_reasoning_effort(
    client: ClaudeSdkClient,
    reasoning_effort: EffortLevel | null,
  ): Promise<void> {
    if (reasoning_effort === null) return;
    try {
      await client.apply_reasoning_effort(reasoning_effort);
    } catch (error) {
      this.break_wire(error_text(error), error);
      throw new B.PromptWriteFailed(error_text(error), { cause: error });
    }
    this.session_reasoning_effort = reasoning_effort;
  }
  private is_catalog_command(content: MessageContent): boolean {
    return (
      content.length === 1 &&
      content[0] instanceof MessageText &&
      message_content_starts_with_command(content, this.available_command_names)
    );
  }
  private async query_argument(
    content: MessageContent,
    user_message_uuid: NonNullable<SDKUserMessage['uuid']> | null = null,
  ): Promise<string | AsyncIterable<SDKUserMessage>> {
    if (user_message_uuid === null && content.length === 1 && content[0] instanceof MessageText)
      return content[0].text;
    const blocks: UserContentBlock[] = [];
    let image_number = 0;
    for (const piece of content) {
      if (piece instanceof MessageText) blocks.push({ type: 'text', text: piece.text });
      else if (piece instanceof MessageImage) {
        let encoded: string;
        let path: string;
        try {
          path = this.message_files.path_of(
            this.resolved_start.conversation_id,
            piece.stored_file_id,
          );
          encoded = Buffer.from(
            await this.message_files.read(
              this.resolved_start.conversation_id,
              piece.stored_file_id,
            ),
          ).toString('base64');
        } catch (error) {
          throw new B.PromptWriteFailed(
            `${piece.stored_file_id} could not be read: ${error_text(error)}`,
            { cause: error },
          );
        }
        blocks.push({ type: 'text', text: `Local path for image ${++image_number}: ${path}` });
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            // The core validates image media. Forward the native value unchanged.
            media_type: piece.media_type as Base64ImageSource['media_type'],
            data: encoded,
          },
        });
      } else if (piece instanceof MessageFile) {
        let path: string;
        try {
          path = this.message_files.path_of(
            this.resolved_start.conversation_id,
            piece.stored_file_id,
          );
        } catch (error) {
          throw new B.PromptWriteFailed(
            `${piece.stored_file_id} could not be read: ${error_text(error)}`,
            { cause: error },
          );
        }
        blocks.push({
          type: 'text',
          text: `Attached file "${piece.file_name}" (${piece.media_type}, ${piece.byte_count} bytes) is available at ${path}.`,
        });
      }
    }
    async function* one_user_message(): AsyncGenerator<SDKUserMessage> {
      yield {
        type: 'user',
        message: { role: 'user', content: blocks },
        parent_tool_use_id: null,
        ...(user_message_uuid === null ? {} : { uuid: user_message_uuid }),
      };
    }
    return one_user_message();
  }
  private set_turn(turn: TurnInFlight | null): void {
    this.turn = turn;
    this.background.commands.set_turn_active(turn !== null);
  }
  async write_prompt(
    turn_token: B.TurnToken,
    content: MessageContent,
    options: PromptOptions,
  ): Promise<B.BackendPromptAccepted> {
    if (this.agent_turn_activation !== null) await this.agent_turn_activation.promise;
    const refused = this.refused_timer_command;
    if (refused !== null) {
      const settled = await observe_promise(
        refused.settled.promise,
        (CLAUDE_CANCEL_QUEUED_TIMEOUT_SECONDS + CLAUDE_CANCEL_SETTLEMENT_TIMEOUT_SECONDS) * 1000,
      );
      if (!settled.completed) {
        const why = 'Claude did not settle the timer run that Regular Staff stopped';
        this.break_wire(why);
        throw new B.PromptWriteFailed(why);
      }
    }
    const reasoning_effort = this.effort_to_apply(options);
    const client = this.connected_client();
    this.require_live_wire();
    const native_command =
      (options.sender_message_count ?? 1) === 1 && this.is_catalog_command(options.sender_content);
    const automatic = options.automatic_compaction ?? false;
    let delivered: MessageContent;
    try {
      delivered =
        automatic || native_command
          ? options.sender_content
          : sender_labeled_composed_message_content(
              content,
              options.sender_content,
              options.sender_label,
            );
    } catch (error) {
      if (error instanceof ComposedMessageDoesNotContainSenderContent)
        throw new B.PromptWriteFailed(error.message, { cause: error });
      throw error;
    }
    if (automatic || native_command) {
      const asked = await this.query_argument(delivered);
      await this.apply_reasoning_effort(client, reasoning_effort);
      this.set_turn(new TurnInFlight(turn_token, automatic));
      try {
        await client.query(asked);
      } catch (error) {
        this.break_wire(error_text(error), error);
        throw new B.PromptWriteFailed(error_text(error), { cause: error });
      }
      return new B.BackendPromptAccepted({ composed_content_delivered: false });
    }
    const uuid = randomUUID();
    const asked = await this.query_argument(delivered, uuid);
    await this.apply_reasoning_effort(client, reasoning_effort);
    const turn = new TurnInFlight(turn_token);
    turn.prompt_uuid = uuid;
    turn.sent_user_message_uuids.add(uuid);
    this.set_turn(turn);
    client.watch_user_message(uuid);
    let failure: unknown = null;
    try {
      await client.query(asked);
    } catch (error) {
      failure = error;
      this.break_wire(error_text(error), error);
    }
    const admission = await client.wait_for_user_message_admission(uuid);
    const reason = failure === null ? '' : `: ${error_text(failure)}`;
    const cause = failure === null ? undefined : { cause: failure };
    if (admission === false) {
      if (this.turn === turn) this.set_turn(null);
      throw new B.BackendPromptRejected(`claude refused the user message${reason}`, cause);
    }
    if (admission !== true) {
      this.break_wire('claude did not acknowledge the user message');
      throw new B.PromptWriteFailed(`claude did not acknowledge the user message${reason}`, cause);
    }
    if (failure !== null) await this.fail_running_turn(error_text(failure));
    return new B.BackendPromptAccepted({ composed_content_delivered: true });
  }
  async steer(
    turn_token: B.TurnToken,
    content: MessageContent,
    options: { sender_content?: MessageContent | null; sender_label: string; message_id?: string },
  ): Promise<B.BackendSteerOutcome> {
    // A steer belongs to its named current turn, never to a pending replacement.
    const sender_content = options.sender_content ?? content;
    const turn = this.turn;
    const refused = (reason: R, detail: string | null = null) =>
      new B.BackendSteerRefused({ refusal_reason: reason, refusal_detail: detail });
    if (!turn || !same_turn(turn.token, turn_token))
      return refused(R.no_running_turn_to_steer_into);
    const uuid = (options.message_id ?? randomUUID()) as ReturnType<typeof randomUUID>;
    const client = this.connected_client();
    const native_command = this.is_catalog_command(sender_content);
    let asked: string | AsyncIterable<SDKUserMessage>;
    try {
      this.require_live_wire();
      asked = await this.query_argument(
        native_command
          ? sender_content
          : sender_labeled_composed_message_content(content, sender_content, options.sender_label),
        uuid,
      );
    } catch (error) {
      if (
        error instanceof ComposedMessageDoesNotContainSenderContent ||
        error instanceof B.NeedsRebind ||
        error instanceof B.PromptWriteFailed
      )
        return refused(R.write_to_backend_failed, error.message);
      throw error;
    }
    if (this.turn !== turn || turn.cancel_requested)
      return refused(R.no_running_turn_to_steer_into);
    try {
      this.require_live_wire();
    } catch (error) {
      if (error instanceof B.NeedsRebind) return refused(R.write_to_backend_failed, error.message);
      throw error;
    }
    client.watch_user_message(uuid);
    turn.owned_steer_uuids.add(uuid);
    turn.sent_user_message_uuids.add(uuid);
    if (this.turn !== turn || turn.cancel_requested || this.client !== client || this.wire_broken) {
      turn.owned_steer_uuids.delete(uuid);
      client.forget_user_message(uuid);
      return refused(
        this.turn !== turn || turn.cancel_requested
          ? R.no_running_turn_to_steer_into
          : R.write_to_backend_failed,
      );
    }
    try {
      await client.query(asked);
    } catch {
      /* A write failure cannot undo native admission. */
    }
    const admission = await client.wait_for_user_message_admission(uuid);
    if (admission === true)
      return new B.BackendSteerAccepted({ composed_content_delivered: !native_command });
    if (admission === false) {
      turn.owned_steer_uuids.delete(uuid);
      return refused(R.write_to_backend_failed);
    }
    return new B.BackendSteerUncertain({ composed_content_delivered: !native_command });
  }
  async cancel_running_turn(): Promise<B.UnreadSteers> {
    const activation = this.agent_turn_activation;
    if (activation !== null) await activation.promise;
    const turn = this.turn;
    if (!turn && activation === null) return { unread_steers: [] };
    if (turn) turn.cancel_requested = true;
    const client = this.connected_client();
    // Claude reports a steer that it read as cancelled too. Only the interrupt names the unread ones.
    const owned = [...(turn?.owned_steer_uuids ?? [])];
    let cancelled: ReadonlySet<string>;
    let still_queued: ReadonlySet<string>;
    try {
      [cancelled, still_queued] = await client.interrupt_and_cancel_queued();
    } catch (error) {
      this.break_wire(error_text(error), error);
      throw new B.PromptWriteFailed(error_text(error), { cause: error });
    }
    if (still_queued.size) {
      this.break_wire('claude did not confirm cancellation of every queued command');
      throw new B.PromptWriteFailed('claude did not confirm cancellation of every queued command');
    }
    const unread_steers = owned.filter((uuid) => cancelled.has(uuid));
    if (!turn) return { unread_steers };
    turn.owned_steer_uuids.clear();
    settle_parked_asks(turn);
    try {
      const ended = await observe_promise(
        turn.ended.promise,
        CLAUDE_CANCEL_SETTLEMENT_TIMEOUT_SECONDS * 1000,
      );
      if (!ended.completed) throw new Error('timeout');
    } catch (error) {
      const why = 'claude cancelled its queue but did not settle the active command';
      this.break_wire(why, error);
      throw new B.PromptWriteFailed(why, { cause: error });
    }
    return { unread_steers };
  }
  async answer_permission_ask(ask_id: string, option_id: string): Promise<AnswerFate> {
    return this.asks.answer_permission(ask_id, option_id);
  }
  async answer_user_input(
    request_id: string,
    answers: readonly UserInputAnswer[],
  ): Promise<AnswerFate> {
    return this.asks.answer_user_input(
      request_id,
      answer_file_references(answers, this.message_files, this.resolved_start.conversation_id),
    );
  }
  /** Claude's questions carry no decline, so a decline is refused. */
  async decline_user_input(request_id: string): Promise<AnswerFate> {
    throw new B.UserInputAnswerWriteFailed(request_id);
  }
  async withdraw_delivery(): Promise<boolean> {
    return true;
  }
  detach(options?: StopOptions): Promise<void> {
    return this.stop(options);
  }
  async local_child_identity(): Promise<LocalChildIdentity | null> {
    return (await this.client?.local_child_identity?.()) ?? null;
  }
  async settled(): Promise<void> {
    await this.stopping?.catch(() => {});
    await this.client?.settled?.();
    while (this.client_settlements.size) await Promise.allSettled([...this.client_settlements]);
  }
  end_work(): void {
    this.client?.end_work?.();
  }
  stop(options?: StopOptions): Promise<void> {
    if (this.stopping === null) {
      const task = this.stop_owned(options);
      this.stopping = task;
      void task.catch(() => {
        if (this.stopping === task) this.stopping = null;
      });
    }
    return options === undefined
      ? this.stopping
      : observe_shutdown(this.stopping, options, 'Claude child cleanup remains unconfirmed');
  }
  private async stop_owned(options?: StopOptions): Promise<void> {
    this.break_wire('this child is being shut down');
    this.background.forget_background_tasks();
    const turn = this.turn;
    this.set_turn(null);
    this.last_ended_turn = null;
    if (turn) {
      stop_waiting_for_steers(turn);
      settle_parked_asks(turn);
    }
    const reader = this.reader;
    if (reader) {
      this.reader_cancel?.abort();
      try {
        await reader;
      } catch (error) {
        console.error(
          `conversation ${this.resolved_start.conversation_id}: Claude message reader failed during cleanup`,
          error,
        );
      } finally {
        this.reader = null;
        this.reader_cancel = null;
      }
    }
    const client = this.client;
    if (client) {
      await client.disconnect(options);
      const settled = client.settled?.() ?? Promise.resolve();
      this.client_settlements.add(settled);
      void settled.finally(() => this.client_settlements.delete(settled)).catch(() => {});
      this.client = null;
    }
  }
  private async end_turn(
    turn: TurnInFlight,
    ending: ConversationTurnEnding,
    error_summary: string | null,
  ): Promise<void> {
    if (this.turn !== turn) return;
    this.set_turn(null);
    this.last_ended_turn = turn;
    stop_waiting_for_steers(turn);
    settle_parked_asks(turn);
    try {
      this.background.forget_foreground_tasks();
      await this.sink.report(
        turn.token,
        new B.TurnEnded({
          ending,
          error_summary,
          account_history_refused: turn.history_refused,
          standard_error_tail:
            ending === ConversationTurnEnding.failed ? this.standard_error_tail() : null,
          child_disposition: this.wire_broken ? 'broken' : 'reusable',
          model_not_found: ending === ConversationTurnEnding.failed && turn.model_not_found,
          account_limit:
            ending === ConversationTurnEnding.failed && turn.rate_limited
              ? claude_account_limit(this.rate_limit_info, new Date())
              : null,
          sign_in_needed: ending === ConversationTurnEnding.failed && turn.sign_in_refused,
        }),
      );
    } finally {
      turn.ended.resolve();
    }
  }
  private async fail_running_turn(why: string): Promise<void> {
    if (this.turn) await this.end_turn(this.turn, ConversationTurnEnding.failed, why);
  }
  private async read_stream(client: ClaudeSdkClient, cancel: AbortSignal): Promise<void> {
    const iterator = client.receive_messages()[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await new Promise<IteratorResult<ClaudeSdkMessage> | null>(
          (resolve, reject) => {
            const stop = () => resolve(null);
            if (cancel.aborted) {
              resolve(null);
              return;
            }
            cancel.addEventListener('abort', stop, { once: true });
            void iterator.next().then(
              (value) => {
                cancel.removeEventListener('abort', stop);
                resolve(value);
              },
              (error) => {
                cancel.removeEventListener('abort', stop);
                reject(error);
              },
            );
          },
        );
        if (next === null) return;
        if (next.done) break;
        await this.take_in(next.value);
        if (cancel.aborted) return;
      }
    } catch (error) {
      if (cancel.aborted) return;
      const why = this.with_standard_error(error_text(error));
      this.break_wire(why, error);
      await this.fail_running_turn(why);
      this.background.forget_background_tasks();
      await this.sink.report(null, new B.BackendStreamEnded());
      return;
    }
    if (cancel.aborted) return;
    const why = this.with_standard_error("the backend's message stream ended");
    this.break_wire(why);
    await this.fail_running_turn(why);
    this.background.forget_background_tasks();
    await this.sink.report(null, new B.BackendStreamEnded());
  }
  private async activate_turn(
    wake_reason: string,
    task_id: string,
    run_id: string | null,
    native_timer: boolean,
  ) {
    if (this.turn !== null || this.agent_turn_activation !== null) return;
    this.background.commands.set_turn_active(true);
    const pending = (async () => {
      const token = await this.sink.start_agent_turn?.(wake_reason, this.reader_cancel?.signal, {
        native_timer,
      });
      if (token !== null && token !== undefined && !this.wire_broken && this.turn === null)
        this.set_turn(new TurnInFlight(token));
    })();
    // A timer command's own result carries no origin. Its lifecycle frame names it.
    const activation = {
      promise: pending,
      task_id,
      run_id,
    };
    this.agent_turn_activation = activation;
    try {
      await pending;
      if (
        native_timer &&
        this.turn === null &&
        !this.wire_broken &&
        !this.reader_cancel?.signal.aborted &&
        this.sink.admits_native_timers?.() === true
      )
        await this.refuse_timer_command(task_id);
    } catch (error) {
      if (this.agent_turn_activation === activation) this.agent_turn_activation = null;
      throw error;
    } finally {
      if (this.turn === null) this.background.commands.set_turn_active(false);
      if (
        this.agent_turn_activation === activation &&
        (this.turn !== null || this.wire_broken || this.reader_cancel?.signal.aborted)
      )
        this.agent_turn_activation = null;
    }
  }
  private async take_in(message: ClaudeSdkMessage): Promise<void> {
    validate_message(message);
    // These facts also arrive before a turn or after its final result. In particular,
    // a write-loss frame names the current session, not necessarily the lost transcript.
    const notice = system_notice(message);
    if (notice !== null) {
      await this.sink.report(null, new B.SystemNoticeReported({ notice_text: notice }));
      return;
    }
    const session_id = durable_session_id(message);
    if (session_id !== null) await this.note_session_id(session_id);
    if (
      message.type === 'system' &&
      message.subtype === 'init' &&
      Array.isArray(message.mcp_servers)
    ) {
      const observed: ObservedRuntimeTool[] = [];
      for (const entry of message.mcp_servers) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Record<string, unknown>;
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        if (!name) continue;
        if (item.source === 'claudeai' && item.status === 'connected') {
          observed.push({
            program: 'Claude Code',
            account: 'Claude',
            name: name.replace(/^claude\.ai\s+/i, ''),
            kind: 'account_tool',
          });
        } else if (item.source === 'plugin') {
          observed.push({
            program: 'Claude Code',
            name,
            kind: 'plugin_server',
          });
        }
      }
      // Claude does not name a server that this run switched off, but its plugin is still there.
      const plugins = new Set(
        (Array.isArray(message.plugins) ? message.plugins : []).map(({ name }) => name),
      );
      for (const { name } of this.resolved_start.old_copies_off ?? []) {
        const plugin = /^plugin:([^:]+):/.exec(name)?.[1];
        if (plugin && plugins.has(plugin) && !observed.some((tool) => tool.name === name))
          observed.push({ program: 'Claude Code', name, kind: 'plugin_server' });
      }
      record_observed_runtime_tools('Claude Code', observed);
    }
    if (this.wire_broken) return;
    if (message.type === 'rate_limit_event') this.rate_limit_info = record(message.rate_limit_info);
    let result_names: ReadonlySet<string> | undefined;
    const activation = this.agent_turn_activation;
    if (message.type === 'result' && activation !== null) {
      const matches = result_matches_background_task(
        message,
        activation.task_id,
        activation.run_id,
      );
      if (this.turn === null || matches || is_background_result(message)) {
        if (this.turn === null || matches) this.agent_turn_activation = null;
        result_names = this.connected_client().user_message_uuids_for_result(
          typeof message.uuid === 'string' ? message.uuid : null,
        );
        // A batched result can also own the new prompt. Its UUID ownership takes precedence.
        if (
          this.turn === null ||
          ![...result_names].some((uuid) => this.turn!.sent_user_message_uuids.has(uuid))
        )
          return;
      }
    }
    const refused = this.refused_timer_command;
    if (
      refused !== null &&
      message.type === 'command_lifecycle' &&
      message.command_uuid === refused.command_uuid &&
      typeof message.state === 'string' &&
      ['completed', 'cancelled', 'discarded', 'refused'].includes(message.state)
    )
      this.settle_refused_timer_command();
    const timer_reason = timer_turn_reason(message);
    if (timer_reason !== null)
      await this.activate_turn(
        timer_reason,
        String(message.command_uuid),
        typeof message.run_id === 'string' ? message.run_id : null,
        true,
      );
    const shell_client =
      message.subtype === 'background_tasks_changed' &&
      worker_ticket_id(this.resolved_start) !== null
        ? (this.client ?? undefined)
        : undefined;
    if (await this.background.take_background(message, shell_client)) return;
    const turn = this.turn;
    if (!turn) {
      // A refused timer run's output is not late output of the turn before it.
      if (
        message.type === 'assistant' &&
        this.last_ended_turn &&
        this.refused_timer_command === null
      )
        await this.events.assistant_message(this.last_ended_turn, message, true);
      return;
    }
    if (message.type === 'stream_event') await this.events.stream_event(turn, message);
    else if (message.type === 'assistant') {
      if (message.error === 'model_not_found' && message.parent_tool_use_id == null)
        turn.model_not_found = true;
      if (message.parent_tool_use_id == null) turn.rate_limited = message.error === 'rate_limit';
      await this.events.assistant_message(turn, message);
    } else if (message.type === 'user') await this.events.user_message(turn, message);
    else if (message.type === 'result') await this.result_message(turn, message, result_names);
    else if (message.type === 'system' && message.subtype === 'permission_denied')
      await this.events.safety_refusal(turn, message);
    else if (message.type === 'system' && message.subtype === 'compact_boundary')
      await this.sink.report(turn.token, new B.ContextCompacted());
  }
  private async note_session_id(session_id: string): Promise<void> {
    if (session_id === this.session_id) {
      this.resume_confirmed = true;
      return;
    }
    if (!this.resume_confirmed) {
      const why = `claude answered under session ${JSON.stringify(session_id)} instead of the session ${JSON.stringify(this.session_id)} this conversation asked to resume, so its memory of this conversation is not there`;
      this.break_wire(why);
      await this.fail_running_turn(why);
      return;
    }
    this.session_id = session_id;
    await this.sink.report(
      null,
      new B.VendorSessionCursorRebound({ vendor_session_cursor: session_id }),
    );
  }
  private forget_settled_steers(turn: TurnInFlight, client: ClaudeSdkClient): void {
    for (const uuid of turn.owned_steer_uuids)
      if (client.user_message_is_settled(uuid)) turn.owned_steer_uuids.delete(uuid);
  }
  private async result_message(
    turn: TurnInFlight,
    message: ClaudeSdkMessage,
    result_names?: ReadonlySet<string>,
  ): Promise<void> {
    const client = this.connected_client();
    const named =
      result_names ??
      client.user_message_uuids_for_result(typeof message.uuid === 'string' ? message.uuid : null);
    // Claude runs turns of its own, such as one for a task notification after a resume. Their
    // results name none of this turn's messages, so they neither end nor charge this turn.
    if (
      !turn.cancel_requested &&
      turn.prompt_uuid !== null &&
      ![...named].some((uuid) => turn.sent_user_message_uuids.has(uuid))
    )
      return;
    if (Array.isArray(message.permission_denials)) {
      for (const denial of message.permission_denials) {
        if (denial !== null && typeof denial === 'object' && !Array.isArray(denial))
          await this.events.safety_refusal(turn, denial as Record<string, unknown>);
      }
    }
    await this.events.usage(turn, message);
    for (const uuid of named) turn.owned_steer_uuids.delete(uuid);
    this.forget_settled_steers(turn, client);
    if (turn.owned_steer_uuids.size) {
      turn.held_result = message;
      this.wait_out_steers(turn, client);
      return;
    }
    await this.end_turn_from_result(turn, message);
  }
  private wait_out_steers(turn: TurnInFlight, client: ClaudeSdkClient): void {
    const waiting_for = [...turn.owned_steer_uuids];
    turn.steer_settlement_watch?.cancelled.resolve();
    const cancelled = new Deferred<void>();
    const task = (async () => {
      try {
        for (const uuid of waiting_for) {
          await Promise.race([client.wait_for_user_message_settlement(uuid), cancelled.promise]);
          if (cancelled.settled) return;
        }
        if (turn.ended.settled || !turn.held_result) return;
        this.forget_settled_steers(turn, client);
        if (!turn.owned_steer_uuids.size) await this.end_turn_from_result(turn, turn.held_result);
      } catch (error) {
        if (!cancelled.settled) await this.fail_running_turn(error_text(error));
      }
    })();
    turn.steer_settlement_watch = { cancelled, task };
    void task.catch(() => {});
  }
  private async end_turn_from_result(turn: TurnInFlight, message: ClaudeSdkMessage): Promise<void> {
    if (
      turn.cancel_requested ||
      message.terminal_reason === 'aborted_streaming' ||
      message.terminal_reason === 'aborted_tools'
    ) {
      await this.end_turn(turn, ConversationTurnEnding.interrupted, null);
    } else if (message.is_error) {
      turn.sign_in_refused = message.api_error_status === 401 || has_no_login(message);
      turn.history_refused =
        !!this.resolved_start.previous_account_id &&
        this.last_ended_turn === null &&
        !turn.rate_limited &&
        !turn.model_not_found &&
        !turn.sign_in_refused &&
        (message.api_error_status === 403 ||
          /(?:another|different) organi[sz]ation|invalid .?signature.? in .?thinking/i.test(
            display_text(message.result ?? message.errors ?? ''),
          ));
      await this.end_turn(
        turn,
        ConversationTurnEnding.failed,
        turn.history_refused ? account_history_refusal() : this.result_error_summary(message),
      );
    } else {
      await this.events.flush_replies(turn);
      await this.end_turn(turn, ConversationTurnEnding.completed, null);
    }
  }
  private note_standard_error(line: string): void {
    this.standard_error.push(line);
    while (
      this.standard_error.reduce((sum, part) => sum + Array.from(part).length, 0) >
        STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS &&
      this.standard_error.length > 1
    )
      this.standard_error.shift();
  }
  private result_error_summary(message: Record<string, unknown>): string {
    const status = typeof message.api_error_status === 'number' ? message.api_error_status : null;
    if (has_no_login(message))
      return 'Claude is not signed in. Sign in to Claude from Regular Staff.';
    if (status === 401)
      return this.launch.home_sign_in === undefined
        ? normalized_failure_summary(null, status)
        : refused_key_words(this.launch.home_sign_in);
    if (Array.isArray(message.errors) && message.errors.length)
      return normalized_failure_summary(message.errors.map(display_text).join('; '), status);
    return normalized_failure_summary(message.result || message.subtype, status);
  }
  private standard_error_tail(): string | null {
    if (!this.standard_error.length) return null;
    return (
      Array.from(this.standard_error.join(''))
        .slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS)
        .join('')
        .trim() || null
    );
  }
  private with_standard_error(why: string): string {
    const tail = this.standard_error_tail();
    return tail === null ? why : `${why}: ${tail}`;
  }
}
export function create_claude_backend_child_factory(
  launch: ClaudeAgentSdkChildLaunch,
  options: {
    child_processes: OwnedChildProcesses;
    one_shot_children: OwnedOneShotChildren;
    worker_supervision: WorkerSupervisionRuntime;
    client_factory?: ClaudeSdkClientFactory;
  },
): B.BackendChildFactory {
  return (values) => new ClaudeAgentSdkBackendChild({ ...values, launch, ...options });
}
