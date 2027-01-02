import type { moved_files_request } from '../ticket_workspaces/moved_files.ts';
import type { awaited_home_request } from '../work_moves/homes_data.ts';
import type { ExecutorCancellation } from '../conversation/cancellations.ts';
/** VPS backend adapter. The Mac retains native process ownership; calls create mailbox rows. */
import { CommandSettlementReason } from './contracts.ts';
import { randomUUID } from 'node:crypto';
import * as backend from '../conversation/backends/contracts.ts';
import { read_safe_backend_failure } from '../conversation/backends/safe_failures.ts';
import { wire_selection_fields } from '../conversation/logic/run_choice.ts';
import type {
  BackendChild,
  BackendEventSink,
  ChildReference,
  SteerFilePreparation,
  TurnToken,
} from '../conversation/backends/contracts.ts';
import {
  AnswerFate,
  PromptDeliveryRefusalReason,
  WorkspacePathPolicy,
  refusal_code,
} from '../conversation/contracts.ts';
import type { ResolvedConversationStart } from '../conversation/contracts.ts';
import type { UserInputAnswer } from '../conversation/events.ts';
import type { MessageContent } from '../conversation/message_content.ts';
import { recorded_failure_detail } from '../conversation/logic/backend_events.ts';
import { pure_posix_path } from '../core/python_path.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { is_shutdown_business_cancellation, observe_shutdown } from '../conversation/shutdown.ts';
import { stored_file_ids } from './input_files.ts';
import { now_ms } from './clock.ts';
import { MAX_ENVELOPE_BYTES } from './configuration.ts';
import { ProtocolRefused, ExecutorValidationError, encode_value } from './protocol.ts';
import { inspect } from 'node:util';
import { skill_text } from '../skills/agent_text.ts';
import { role_text, prompt_text } from './agent_instructions.ts';
import { validate_skill_snapshot } from './skills.ts';
import type {
  WireTypes,
  ChildCommandArguments,
  ChildOperation,
  OldCopyAccounts,
  StartingHome,
} from './wire.generated.ts';

// Measure the complete start with the wire defaults and room for the largest sequence.
// A copy that does not fit must not displace a required skill or a later, smaller copy.
function fit_personal_skills(command: WireTypes['ChildCommand']) {
  if (command.arguments.kind !== 'start') return;
  const snapshot = command.arguments.canonical_skill_snapshot;
  const copies = snapshot.sources.filter((source) => source.personal);
  if (!copies.length) return;
  snapshot.sources = snapshot.sources.filter((source) => !source.personal);
  const base = encode_value(
    {
      command_id: command.command_id,
      command_sequence: Number.MAX_SAFE_INTEGER,
      created_at_vps_ms: Number.MAX_SAFE_INTEGER,
      child_command: command,
      model_list_request: null,
    },
    'MailboxCommand',
  );
  const skipped: string[] = [];
  let remaining = MAX_ENVELOPE_BYTES - Buffer.byteLength(JSON.stringify(base));
  for (const copy of copies) {
    const bytes = 1 + Buffer.byteLength(JSON.stringify(copy));
    if (bytes > remaining) {
      skipped.push(copy.skill_name);
      continue;
    }
    snapshot.sources.push(copy);
    remaining -= bytes;
  }
  return skipped;
}

export type SkillSnapshotSupplier = (
  start: ResolvedConversationStart,
  too_large: string[],
) => WireTypes['CanonicalSkillSnapshot'];
export type WorkspaceRepositorySupplier = (
  start: ResolvedConversationStart,
) => WireTypes['WorkspaceRepository'] | null;
export interface RemoteChildCommands {
  record_missing_skills?(names: string[]): void;
  start_command(child: ChildReference): WireTypes['ChildCommand'] | null;
  put(command: WireTypes['ChildCommand']): Promise<boolean>;
  /** Observe the exact durable native result after placement, outside receipt locks. */
  wait_prompt_result(
    command: WireTypes['ChildCommand'],
    options: { signal: AbortSignal },
  ): Promise<WireTypes['CommandOutcome']>;
  machine_is_present(): boolean;
  supports_staff_command?(child: ChildReference): boolean;
  supports_steer_file_preparation?(child: ChildReference): boolean;
  prepare_steer_files?(
    command: WireTypes['ChildCommand'],
  ): Promise<WireTypes['CommandOutcome'] | null>;
  takes_agent_access(): boolean;
  change_access(command: WireTypes['ChildCommand']): Promise<WireTypes['CommandOutcome'] | null>;
  /** A machine that fetched a steer and gave no answer in time can still answer later. */
  deliver_steer(
    command: WireTypes['ChildCommand'],
  ): Promise<WireTypes['CommandOutcome'] | 'no_answer' | null>;
  stop(command: WireTypes['ChildCommand']): Promise<WireTypes['CommandOutcome']>;
  save_answer(command: WireTypes['ChildCommand']): Promise<boolean>;
  cancel_initial_delivery(child: ChildReference, command_ids: readonly string[]): Promise<boolean>;
  retire_child(child: ChildReference): void;
}
function raise_for(outcome: WireTypes['CommandOutcome']): void {
  if (outcome.disposition === 'uncertain') {
    const safe = read_safe_backend_failure(outcome.result.error_message);
    throw backend.RemoteCommandUncertain.with_safe_reason(
      outcome.command_id,
      safe?.sentence ?? null,
    );
  }
  if (outcome.disposition !== 'refused') return;
  const result = outcome.result;
  if (result.reason === CommandSettlementReason.executor_process_replaced)
    throw new backend.MachineProcessReplaced(REPLACED_MESSAGE);
  const code = refusal_code(result.refusal_code);
  if (code !== null) throw new backend.AgentNotInstalled(String(result.error_message), code);
  const error_name = String(
    Object.hasOwn(result, 'error_type') ? result.error_type : 'BackendSpawnFailed',
  );
  if (error_name === 'BackendPromptRejected')
    throw new backend.BackendPromptRejected(
      String(
        Object.hasOwn(result, 'error_message') ? result.error_message : 'provider rejected prompt',
      ),
    );
  if (error_name === 'NeedsRebind')
    throw new backend.NeedsRebind(String(result.error_message ?? 'remote operation refused'), {
      failed_child_recovery: result.failed_child_recovery === true,
    });
  // The attachment refusal rides the PromptWriteRefused tag with this narrow discriminator, so an
  // older home still refuses to write plainly. A home that reads it maps it to the attachment reason.
  if (error_name === 'PromptWriteRefused' && result.refusal_subtype === 'attachment_not_supported')
    throw new backend.PromptAttachmentUnsupported(
      String(
        Object.hasOwn(result, 'error_message') ? result.error_message : 'remote operation refused',
      ),
    );
  const errors: Record<string, new (message: string) => backend.BackendAdapterError> = {
    BackendSpawnFailed: backend.BackendSpawnFailed,
    SessionContinuityFailed: backend.SessionContinuityFailed,
    SessionLoadFailed: backend.SessionLoadFailed,
    PromptWriteFailed: backend.PromptWriteFailed,
    PromptWriteRefused: backend.PromptWriteRefused,
    PermissionAnswerWriteFailed: backend.PermissionAnswerWriteFailed,
    UserInputAnswerWriteFailed: backend.UserInputAnswerWriteFailed,
    NeedsRebind: backend.NeedsRebind,
  };
  const ErrorType = Object.hasOwn(errors, error_name)
    ? errors[error_name]!
    : backend.BackendSpawnFailed;
  throw new ErrorType(
    String(
      Object.hasOwn(result, 'error_message') ? result.error_message : 'remote operation refused',
    ),
  );
}
const REPLACED_MESSAGE = 'The machine process that owned this agent was replaced';
/** Says when the machine must bring a moved Ticket's files or a moved home before the start. */
type TicketFilesSupplier = (start: ResolvedConversationStart) =>
  | (ReturnType<typeof moved_files_request> & { starting_home?: StartingHome })
  | (ReturnType<typeof awaited_home_request> & {
      manager_frame?: string;
      starting_home?: StartingHome;
      old_copies?: OldCopyAccounts;
    });
export class MachineRemoteChild implements BackendChild {
  readonly reference: ChildReference;
  readonly event_sink: BackendEventSink | null;
  readonly initial_history_complete: boolean;
  process_session_identity?: string;
  default_model_ids?: string[];
  initial_delivery_cancelled = false;
  private readonly commands: RemoteChildCommands;
  private readonly skill_snapshot_supplier: SkillSnapshotSupplier;
  private readonly workspace_repository_supplier: WorkspaceRepositorySupplier;
  private readonly ticket_files_supplier: TicketFilesSupplier;
  private delivery_commands: WireTypes['ChildCommand'][] = [];
  private readonly initial_puts = new Set<Promise<boolean>>();
  private readonly delivery_cancellation = new AbortController();
  private readonly pending_prompt: WireTypes['ChildCommand'] | null;
  private readonly previous_manager_id: string | null;
  private ends_work = false;
  private stop_task: Promise<void> | null = null;
  private stop_settlement: Promise<void> = Promise.resolve();
  constructor(
    reference: ChildReference,
    commands: RemoteChildCommands,
    skill_snapshot_supplier: SkillSnapshotSupplier,
    options: {
      event_sink?: BackendEventSink | null;
      initial_history_complete?: boolean;
      pending_prompt?: WireTypes['ChildCommand'] | null;
      workspace_repository_supplier?: WorkspaceRepositorySupplier;
      ticket_files_supplier?: TicketFilesSupplier;
      previous_manager_id?: string | null;
    } = {},
  ) {
    this.pending_prompt = options.pending_prompt ?? null;
    this.previous_manager_id = options.previous_manager_id ?? null;
    if (this.pending_prompt !== null) this.delivery_commands.push(this.pending_prompt);
    this.reference = reference;
    this.commands = commands;
    this.skill_snapshot_supplier = skill_snapshot_supplier;
    this.workspace_repository_supplier = options.workspace_repository_supplier ?? (() => null);
    this.ticket_files_supplier = options.ticket_files_supplier ?? (() => ({}));
    this.event_sink = options.event_sink ?? null;
    this.initial_history_complete = options.initial_history_complete ?? true;
  }
  async detach(options?: StopOptions): Promise<void> {
    this.delivery_cancellation.abort(
      new DOMException('Remote prompt observation detached.', 'AbortError'),
    );
    this.commands.retire_child(this.reference);
    if (this.stop_task !== null) await this.observe_stop(this.stop_settlement, options);
  }
  async withdraw_delivery(): Promise<boolean> {
    this.initial_delivery_cancelled = true;
    await Promise.allSettled([...this.initial_puts]);
    const may_have_sent = await this.commands.cancel_initial_delivery(
      this.reference,
      this.delivery_commands.map((command) => command.command_id),
    );
    this.delivery_cancellation.abort(new backend.DeliveryCancelled());
    return this.initial_history_complete && !may_have_sent;
  }
  private command(
    arguments_: ChildCommandArguments & { kind: ChildOperation },
    turn: TurnToken | null = null,
  ): WireTypes['ChildCommand'] {
    return {
      command_id: randomUUID(),
      child: this.reference,
      operation: arguments_.kind,
      turn,
      arguments: arguments_,
    };
  }
  private async put_initial(command: WireTypes['ChildCommand']): Promise<boolean> {
    if (this.initial_delivery_cancelled) throw new backend.DeliveryCancelled();
    if (command.operation === 'write_prompt')
      this.delivery_commands = this.delivery_commands.filter(
        (earlier) => earlier.operation === 'start',
      );
    this.delivery_commands.push(command);
    const put = this.commands.put(command);
    this.initial_puts.add(put);
    void put.then(
      () => this.initial_puts.delete(put),
      () => this.initial_puts.delete(put),
    );
    return await put;
  }
  async start(
    start: ResolvedConversationStart,
    options: { vendor_session_cursor: string | null; require_session_load?: boolean },
  ): Promise<void> {
    const staff = this.commands.supports_staff_command?.(this.reference) === true;
    const too_large: string[] = [];
    let snapshot: WireTypes['CanonicalSkillSnapshot'];
    try {
      const saved = this.skill_snapshot_supplier(start, too_large);
      snapshot = {
        ...saved,
        sources: saved.sources.map((source) => ({
          ...source,
          source_text: source.personal
            ? source.source_text
            : skill_text(source.skill_name, source.source_text, staff),
        })),
      };
      validate_skill_snapshot(snapshot);
    } catch (error) {
      throw new backend.BackendSpawnFailed(
        `Canonical skill snapshot unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    let workspace_repository: WireTypes['WorkspaceRepository'] | null;
    try {
      workspace_repository = this.workspace_repository_supplier(start);
    } catch (error) {
      throw new backend.BackendSpawnFailed(
        `Project repository configuration unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const moved_files = this.ticket_files_supplier(start);
    let workspace_home_relative: string | null = null;
    if (start.workspace_path_policy === WorkspacePathPolicy.executor_default) {
      const path = pure_posix_path(start.workspace_folder);
      if (!path.startsWith('/'))
        throw new ExecutorValidationError(`${inspect(path)} is not in the subpath of '/'`);
      workspace_home_relative = path.replace(/^\/+/, '') || null;
    }
    const command = this.command({
      kind: 'start',
      ...(this.previous_manager_id === null
        ? {}
        : { previous_manager_id: this.previous_manager_id }),
      ...moved_files,
      canonical_skill_snapshot: snapshot,
      resolved_start: {
        ...start,
        backend_key: start.backend_key,
        role_materials:
          start.role_materials === null
            ? null
            : {
                ...start.role_materials,
                role_text: role_text(start.role_materials.role_text, staff),
                identity_environment_variables:
                  start.role_materials.identity_environment_variables.map(([name, value]) => [
                    name,
                    value,
                  ]),
              },
      },
      vendor_session_cursor: options.vendor_session_cursor,
      workspace_home_relative,
      workspace_repository,
    });
    let placed: boolean;
    try {
      const missed = fit_personal_skills(command);
      placed = await this.put_initial(command);
      if (placed && snapshot.personal_version === undefined)
        this.commands.record_missing_skills?.([...too_large, ...(missed ?? [])]);
    } catch (error) {
      if (error instanceof ProtocolRefused) throw new backend.BackendSpawnFailed(error.message);
      throw error;
    }
    if (!placed) throw new backend.MachineProcessReplaced(REPLACED_MESSAGE);
    if (options.require_session_load) await this.observe_session_load(command);
  }
  async observe_session_load(command = this.commands.start_command(this.reference)): Promise<void> {
    if (!command) throw new backend.SessionLoadFailed('The original start command is missing.');
    const outcome = await this.commands.wait_prompt_result(command, {
      signal: this.delivery_cancellation.signal,
    });
    // The machine can have fetched the start, but the prompt still waits for this result.
    if (outcome.result.reason === CommandSettlementReason.executor_process_replaced)
      throw new backend.MachineProcessReplaced(REPLACED_MESSAGE);
    raise_for(outcome);
    const ids = outcome.result.default_model_ids;
    if (Array.isArray(ids))
      this.default_model_ids = ids.filter(
        (id): id is string => typeof id === 'string' && !!id.trim(),
      );
    if (typeof outcome.result.process_session_identity === 'string')
      this.process_session_identity = outcome.result.process_session_identity;
  }
  get instructions() {
    const staff = this.commands.supports_staff_command?.(this.reference) === true;
    return {
      role: (text: string) => role_text(text, staff),
      message: (text: string, sender: string | null | undefined) =>
        prompt_text(text, sender, staff),
    };
  }
  async write_prompt(
    turn: TurnToken,
    content: MessageContent,
    options: Parameters<BackendChild['write_prompt']>[2],
  ): Promise<backend.BackendPromptAccepted> {
    const command = this.command(
      {
        kind: 'write_prompt',
        content: [...content],
        sender_label: options.sender_label,
        sender_content: [...options.sender_content],
        sender_message_count: options.sender_message_count ?? 1,
        mode: options.mode,
        ...wire_selection_fields(options.selection_change),
        automatic_compaction: options.automatic_compaction ?? false,
      },
      turn,
    );
    let placed: boolean;
    try {
      placed = await this.put_initial(command);
    } catch (error) {
      if (error instanceof ProtocolRefused) throw new backend.PromptWriteRefused(error.message);
      throw error;
    }
    if (!placed) throw new backend.MachineProcessReplaced(REPLACED_MESSAGE);
    return this.observe_prompt(command);
  }
  resume_prompt_admission(turn: TurnToken): Promise<backend.BackendPromptAccepted> {
    const command = this.pending_prompt;
    if (
      command === null ||
      command.turn?.conversation_id !== turn.conversation_id ||
      command.turn.turn_number !== turn.turn_number
    )
      return Promise.reject(new backend.DeliveryCancelled());
    return this.observe_prompt(command);
  }
  private async observe_prompt(
    command: WireTypes['ChildCommand'],
  ): Promise<backend.BackendPromptAccepted> {
    const outcome = await this.commands.wait_prompt_result(command, {
      signal: this.delivery_cancellation.signal,
    });
    raise_for(outcome);
    if (outcome.result.kind !== 'prompt_accepted')
      throw new ExecutorValidationError('Prompt succeeded without native acceptance');
    return new backend.BackendPromptAccepted({
      composed_content_delivered: outcome.result.composed_content_delivered === true,
      agent_acceptance_proven: outcome.result.agent_acceptance_proven === true,
    });
  }
  supports_steer_file_preparation(): boolean {
    return this.commands.supports_steer_file_preparation?.(this.reference) === true;
  }
  async prepare_steer_files(
    turn: TurnToken,
    content: MessageContent,
    existing_command_id?: string,
  ): Promise<SteerFilePreparation> {
    if (!this.supports_steer_file_preparation() || !this.commands.prepare_steer_files)
      return { kind: 'unavailable' };
    const command = this.command(
      { kind: 'prepare_steer_files', stored_file_ids: stored_file_ids(content) },
      turn,
    );
    let outcome: WireTypes['CommandOutcome'] | null;
    try {
      outcome = await this.commands.prepare_steer_files(
        existing_command_id === undefined
          ? command
          : { ...command, command_id: existing_command_id },
      );
    } catch (error) {
      if (error instanceof ProtocolRefused) return { kind: 'unavailable' };
      throw error;
    }
    if (outcome === null || !this.supports_steer_file_preparation()) return { kind: 'unavailable' };
    if (outcome.disposition === 'succeeded')
      return { kind: 'ready', command_id: outcome.command_id };
    if (
      outcome.disposition === 'refused' &&
      outcome.result.error_type === 'PromptWriteRefused' &&
      typeof outcome.result.error_message === 'string'
    )
      return { kind: 'refused', reason: outcome.result.error_message };
    return { kind: 'unavailable' };
  }
  async steer(
    turn: TurnToken,
    content: MessageContent,
    options: Parameters<BackendChild['steer']>[2],
  ): Promise<backend.BackendSteerOutcome> {
    const not_delivered = new backend.BackendSteerRefused({
      refusal_reason: PromptDeliveryRefusalReason.remote_steer_not_delivered,
    });
    if (!this.commands.machine_is_present()) return not_delivered;
    let outcome: WireTypes['CommandOutcome'] | 'no_answer' | null;
    try {
      outcome = await this.commands.deliver_steer(
        this.command(
          {
            kind: 'steer',
            prepared_files_command_id: options.prepared_files_command_id,
            content: [...content],
            sender_content: options.sender_content == null ? null : [...options.sender_content],
            sender_label: options.sender_label,
          },
          turn,
        ),
      );
    } catch (error) {
      if (error instanceof ProtocolRefused) return not_delivered;
      throw error;
    }
    if (outcome === null) return not_delivered;
    if (outcome === 'no_answer')
      return new backend.BackendSteerUncertain({ composed_content_delivered: null });
    const delivered = outcome.result.composed_content_delivered;
    if (outcome.disposition === 'uncertain')
      return new backend.BackendSteerUncertain({
        composed_content_delivered: typeof delivered === 'boolean' ? delivered : null,
      });
    raise_for(outcome);
    const result = outcome.result;
    if (!Object.hasOwn(result, 'kind')) throw new ExecutorValidationError('kind');
    if (result.kind === 'steer_refused') {
      if (!Object.hasOwn(result, 'refusal_reason'))
        throw new ExecutorValidationError('refusal_reason');
      const reason =
        typeof result.refusal_reason === 'string'
          ? result.refusal_reason
          : inspect(result.refusal_reason);
      if (
        !Object.values(PromptDeliveryRefusalReason).includes(reason as PromptDeliveryRefusalReason)
      )
        throw new ExecutorValidationError(
          `${inspect(reason)} is not a valid PromptDeliveryRefusalReason`,
        );
      // An older executor sends no detail. A malformed detail is dropped, not fatal.
      return new backend.BackendSteerRefused({
        refusal_reason: reason as PromptDeliveryRefusalReason,
        refusal_detail:
          typeof result.refusal_detail === 'string'
            ? recorded_failure_detail(result.refusal_detail)
            : null,
      });
    }
    if (result.kind === 'steer_uncertain')
      return new backend.BackendSteerUncertain({
        composed_content_delivered: typeof delivered === 'boolean' ? delivered : null,
      });
    return new backend.BackendSteerAccepted({
      composed_content_delivered: Object.hasOwn(result, 'composed_content_delivered')
        ? Boolean(delivered)
        : true,
    });
  }
  async cancel_running_turn(cancellation?: ExecutorCancellation): Promise<boolean> {
    const command = this.command({ kind: 'cancel_running_turn' }, cancellation?.turn);
    return this.commands.put(
      cancellation ? { ...command, command_id: cancellation.command_id } : command,
    );
  }
  async observe_cancellation(
    cancellation: ExecutorCancellation,
  ): Promise<backend.CancellationResult> {
    const command = this.command({ kind: 'cancel_running_turn' }, cancellation.turn);
    const outcome = await this.commands.wait_prompt_result(
      { ...command, command_id: cancellation.command_id },
      { signal: this.delivery_cancellation.signal },
    );
    if (outcome.disposition === 'succeeded' && outcome.result.cancellation === 'published')
      return 'published';
    if (outcome.result.cancellation === 'publication_failed') return 'publication_failed';
    this.process_session_identity =
      outcome.result.cancellation === 'unconfirmed' &&
      typeof outcome.result.process_session_identity === 'string'
        ? outcome.result.process_session_identity
        : undefined;
    return 'unconfirmed';
  }
  async change_access({ asks_first = false, mode }: backend.ChangedAccess): Promise<void> {
    if (!this.commands.takes_agent_access()) {
      if (asks_first)
        throw new Error(
          'This machine must finish its update before its agents can take this mode.',
        );
      return;
    }
    const outcome = await this.commands.change_access(
      this.command({ kind: 'change_access', asks_first, ...(mode === undefined ? {} : { mode }) }),
    );
    if (outcome === null) throw new Error('The machine did not confirm the new access in time.');
    raise_for(outcome);
  }
  saved_start() {
    const saved = this.commands.start_command(this.reference)?.arguments;
    return saved?.kind === 'start' ? saved.resolved_start : null;
  }
  private async save_answer(answer: WireTypes['DurableAnswer']): Promise<AnswerFate> {
    const arguments_: ChildCommandArguments & { kind: ChildOperation } =
      answer.ask.kind === 'permission'
        ? {
            kind: 'answer_permission_ask',
            ask_id: answer.ask.ask_id,
            option_id: answer.option_id || '',
            answer,
          }
        : {
            kind: 'answer_user_input',
            request_id: answer.ask.ask_id,
            answers: answer.user_input_answers || [],
            ...(answer.user_input_action === 'decline'
              ? { user_input_action: answer.user_input_action }
              : {}),
            answer,
          };
    const command: WireTypes['ChildCommand'] = {
      command_id: answer.answer_id,
      child: this.reference,
      operation: arguments_.kind,
      turn: answer.ask.turn,
      arguments: arguments_,
    };
    let saved: boolean;
    try {
      saved = await this.commands.save_answer(command);
    } catch (error) {
      if (error instanceof ProtocolRefused) return AnswerFate.refused;
      throw error;
    }
    return saved ? AnswerFate.saved : AnswerFate.refused;
  }
  async answer_permission_ask(
    ask_id: string,
    option_id: string,
    options: { answer_id?: string | null; turn_token?: TurnToken | null } = {},
  ): Promise<AnswerFate> {
    if (options.answer_id == null || options.turn_token == null) return AnswerFate.refused;
    return this.save_answer({
      answer_id: options.answer_id,
      ask: { child: this.reference, turn: options.turn_token, ask_id, kind: 'permission' },
      option_id,
      accepted_at_vps_ms: now_ms(),
      user_input_answers: null,
    });
  }
  async answer_user_input(
    request_id: string,
    answers: readonly UserInputAnswer[],
    options: { answer_id?: string | null; turn_token?: TurnToken | null } = {},
  ): Promise<AnswerFate> {
    if (options.answer_id == null || options.turn_token == null) return AnswerFate.refused;
    return this.save_answer({
      answer_id: options.answer_id,
      ask: {
        child: this.reference,
        turn: options.turn_token,
        ask_id: request_id,
        kind: 'user_input',
      },
      option_id: null,
      accepted_at_vps_ms: now_ms(),
      user_input_answers: answers.map((answer) => ({
        question_id: answer.question_id,
        answers: [...answer.answers],
        ...(answer.attachments?.length
          ? { attachments: answer.attachments.map((piece) => ({ ...piece })) }
          : {}),
      })),
    });
  }
  /**
   * A decline rides the same answer command, tagged `decline` and carrying no selections. The
   * current executor must advertise that it can decline. The mailbox checks that in the transaction
   * that inserts the command, and refuses otherwise, which leaves the question answerable.
   */
  async decline_user_input(
    request_id: string,
    options: { answer_id?: string | null; turn_token?: TurnToken | null } = {},
  ): Promise<AnswerFate> {
    if (options.answer_id == null || options.turn_token == null) return AnswerFate.refused;
    return this.save_answer({
      answer_id: options.answer_id,
      ask: {
        child: this.reference,
        turn: options.turn_token,
        ask_id: request_id,
        kind: 'user_input',
      },
      option_id: null,
      accepted_at_vps_ms: now_ms(),
      user_input_action: 'decline',
      user_input_answers: [],
    });
  }
  settled(): Promise<void> {
    return this.stop_settlement;
  }
  private observe_stop(task: Promise<void>, options?: StopOptions): Promise<void> {
    return options === undefined ? task : observe_shutdown(task, options, 'remote child stop');
  }
  end_work(): void {
    this.ends_work = true;
  }
  stop(options?: StopOptions, cancellation?: ExecutorCancellation): Promise<void> {
    if (this.stop_task === null) {
      const task = (async () => {
        const command = this.command(
          { kind: 'stop', ...(this.ends_work ? { ends_work: true } : {}) },
          cancellation?.turn,
        );
        raise_for(
          await this.commands.stop(
            cancellation ? { ...command, command_id: cancellation.command_id } : command,
          ),
        );
      })();
      this.stop_task = task;
      // The machine keeps a stop that is still open when the home shuts down, so the home has
      // nothing left to finish. The answer reaches the next start of the home.
      this.stop_settlement = task.catch((error: unknown) => {
        if (!is_shutdown_business_cancellation(error)) throw error;
      });
      void this.stop_settlement.catch(() => {});
      void task.catch(() => {
        if (this.stop_task === task) this.stop_task = null;
      });
    }
    return this.observe_stop(this.stop_task, options);
  }
}
