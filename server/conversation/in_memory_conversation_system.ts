/** A small conversation fake for tests that only need messages to start, queue and end. */
import { isDeepStrictEqual } from 'node:util';
import type { Principal } from '../core/contracts.ts';
import {
  ConversationAlreadyStarted,
  HeldPrompt,
  PromptDeliveryInjected,
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliveryStarted,
  PromptDeliverySuppressed,
  type WaitingMessage,
} from './contracts.ts';
import type {
  ConversationStartRequest,
  ConversationSystem,
  DeploymentRecoveryReference,
  HeldPromptPromotionFate,
  HeldPromptPromotionMode,
  PromptDeliveryFate,
  PromptDeliveryMode,
  PromptDeliveryRefusalReason,
  PromptQueueReason,
  ResolvedConversationStart,
} from './contracts.ts';
import {
  MessageText,
  message_content_text,
  prefix_message_content_text,
  require_message_content,
  sender_labeled_composed_message_content,
} from './message_content.ts';
import type { MessageContent } from './message_content.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { resolve_conversation_start_request } from './logic/conversation_start_resolution.ts';
import { leading_run_that_can_share_a_turn, one_prompt_from } from './logic/held_line.ts';
import type { SelectionChange } from './logic/run_choice.ts';

type SendOptions = Parameters<ConversationSystem['send']>[2];
type OwnerMessageOptions = Parameters<ConversationSystem['record_message_to_owner']>[2];
type AgentMessageOptions = Parameters<ConversationSystem['record_message_to_agent']>[2];

export const InMemoryConversationObservationKind = {
  prompt_delivered: 'prompt_delivered',
  prompt_delivery_refused: 'prompt_delivery_refused',
  prompt_discarded: 'prompt_discarded',
  message_to_owner: 'message_to_owner',
  message_to_agent: 'message_to_agent',
} as const;
export type InMemoryConversationObservationKind =
  (typeof InMemoryConversationObservationKind)[keyof typeof InMemoryConversationObservationKind];
export class InMemoryConversationObservation {
  readonly kind: InMemoryConversationObservationKind;
  readonly content: MessageContent | null = null;
  readonly sender_label: string | null = null;
  readonly mode: PromptDeliveryMode | null = null;
  readonly refusal_reason: PromptDeliveryRefusalReason | null = null;
  readonly sender_message_id: string | null = null;
  readonly sent_at_unix_milliseconds: number | null = null;
  readonly sender: Principal | null = null;
  readonly recipient: Principal | null = null;
  constructor(
    options: { kind: InMemoryConversationObservationKind } & Partial<
      Omit<InMemoryConversationObservation, 'text'>
    >,
  ) {
    this.kind = options.kind;
    Object.assign(this, options);
  }
  get text(): string | null {
    return this.content === null ? null : message_content_text(this.content);
  }
}
export class InMemoryBackendPromptWrite {
  readonly content: MessageContent;
  readonly sender_label: string;
  readonly mode: PromptDeliveryMode;
  constructor(options: {
    content: MessageContent;
    sender_label: string;
    mode: PromptDeliveryMode;
  }) {
    this.content = options.content;
    this.sender_label = options.sender_label;
    this.mode = options.mode;
  }
  get text(): string {
    return message_content_text(this.content);
  }
}
interface BackendSession {
  prompt_writes: InMemoryBackendPromptWrite[];
  model: string | null;
  reasoning_effort: string | null;
}
interface HeldMessage {
  requested_mode: PromptDeliveryMode;
  held_prompt_id: string;
  content: MessageContent;
  sender_label: string;
  selection_change: SelectionChange | null;
  sender_message_id: string | null;
  sent_at_unix_milliseconds: number | null;
  sender: Principal | null;
  recipient: Principal | null;
  snapshot_sent_at_unix_milliseconds: number;
  queue_reason: PromptQueueReason;
  recovery_references: readonly DeploymentRecoveryReference[];
}
interface ConversationState {
  resolved_start: ResolvedConversationStart;
  current_model: string | null;
  current_reasoning_effort: string | null;
  backend_session: BackendSession | null;
  turn_is_running: boolean;
  held_prompts: HeldMessage[];
  held_prompts_created: number;
  observations: InMemoryConversationObservation[];
  armed_backend_write_failure: boolean;
  has_delivered_prompt: boolean;
}
interface DeliveryOptions {
  selection_change?: SelectionChange | null;
  sender_message_id?: string | null;
  sent_at_unix_milliseconds?: number | null;
  sender?: Principal | null;
  recipient?: Principal | null;
  recovery_references?: readonly DeploymentRecoveryReference[];
  recorded_messages?: readonly HeldMessage[];
}
function messageIdentity(value: {
  content: MessageContent | null;
  sender_label: string | null;
  sender: Principal | null;
  recipient: Principal | null;
}): unknown[] {
  return [value.content, value.sender_label, value.sender, value.recipient];
}
function changedMessage(): never {
  throw new Error('sender_message_id already names a different message');
}

export class InMemoryConversationSystem implements ConversationSystem {
  private readonly _conversations = new Map<string, ConversationState>();
  readonly write_admission = new WriteAdmission(null);
  has_pending_update_sends(): boolean {
    return (
      this.write_admission.active ||
      [...this._conversations.values()].some((state) => state.held_prompts.length > 0)
    );
  }
  workspace_activity(): 'idle' | 'busy' | 'unknown' {
    if (this.write_admission.sealed) return 'unknown';
    if (
      this.write_admission.active ||
      [...this._conversations.values()].some(
        (state) => state.turn_is_running || state.held_prompts.length > 0,
      )
    )
      return 'busy';
    return 'idle';
  }
  update_interrupted_work(): readonly string[] {
    return [
      ...new Set(
        [...this._conversations.values()]
          .filter((state) => state.turn_is_running || state.held_prompts.length)
          .map((state) => `${state.resolved_start.backend_key} conversation`),
      ),
    ];
  }
  async start_conversation(request: ConversationStartRequest): Promise<void> {
    if (!this.write_admission.admits('send')) throw this.write_admission.refusal();
    const resolved = resolve_conversation_start_request(request);
    if (this._conversations.has(resolved.conversation_id))
      throw new ConversationAlreadyStarted(resolved.conversation_id);
    this._conversations.set(resolved.conversation_id, {
      resolved_start: resolved,
      current_model: resolved.model,
      current_reasoning_effort: resolved.reasoning_effort,
      backend_session: null,
      turn_is_running: false,
      held_prompts: [],
      held_prompts_created: 0,
      observations: [],
      armed_backend_write_failure: false,
      has_delivered_prompt: false,
    });
  }
  async send(
    conversation_id: string,
    content: MessageContent,
    options: SendOptions,
  ): Promise<PromptDeliveryFate> {
    if (!this.write_admission.admits('send')) throw this.write_admission.refusal();
    require_message_content(content);
    const {
      sender_label,
      mode = 'queue',
      sender_message_id = null,
      sender = null,
      recipient = null,
      selection_change = null,
    } = options;
    if (options.record_refusal && sender_message_id === null)
      throw new Error('record_refusal requires a sender_message_id');
    const state = this._conversations.get(conversation_id);
    if (!state) return new PromptDeliveryRefused({ refusal_reason: 'no_such_conversation' });
    if (sender_message_id !== null) {
      for (const [position, held] of state.held_prompts.entries()) {
        if (held.sender_message_id !== sender_message_id) continue;
        if (
          !isDeepStrictEqual(
            [...messageIdentity(held), held.selection_change],
            [...messageIdentity({ content, sender_label, sender, recipient }), selection_change],
          )
        )
          changedMessage();
        return new PromptDeliveryQueued({ queue_position: position + 1 });
      }
      for (const observed of [...state.observations].reverse()) {
        if (observed.sender_message_id !== sender_message_id) continue;
        if (
          !isDeepStrictEqual(
            messageIdentity(observed),
            messageIdentity({ content, sender_label, sender, recipient }),
          )
        )
          changedMessage();
        if (observed.kind === 'prompt_delivered')
          return observed.mode === 'steer'
            ? new PromptDeliveryInjected()
            : new PromptDeliveryStarted();
        if (observed.kind === 'prompt_delivery_refused')
          return new PromptDeliveryRefused({ refusal_reason: observed.refusal_reason! });
        if (observed.kind === 'prompt_discarded')
          return new PromptDeliverySuppressed({ reason: 'discarded' });
        changedMessage();
      }
    }
    if (!state.turn_is_running)
      return this._start_turn(
        state,
        content,
        sender_label,
        mode === 'steer' ? 'queue' : mode,
        options,
      );
    if (mode === 'queue')
      return this._hold_prompt(state, content, sender_label, 'requested', mode, options);
    if (mode === 'steer') {
      let queue_reason: PromptQueueReason;
      if (content.some((piece) => !(piece instanceof MessageText))) queue_reason = 'attachment';
      else if (selection_change !== null) queue_reason = 'run_change';
      else {
        const fate = this._steer(state, content, sender_label, options);
        if (fate instanceof PromptDeliveryInjected) return fate;
        queue_reason = 'steer_refused';
      }
      return this._hold_prompt(state, content, sender_label, queue_reason, mode, options);
    }
    state.turn_is_running = false;
    const fate = this._start_turn(state, content, sender_label, mode, options);
    if (fate instanceof PromptDeliveryRefused) this._drain(state);
    return fate;
  }
  private _hold_prompt(
    state: ConversationState,
    content: MessageContent,
    sender_label: string,
    queue_reason: PromptQueueReason,
    requested_mode: PromptDeliveryMode,
    options: DeliveryOptions,
  ): PromptDeliveryQueued {
    state.held_prompts_created += 1;
    state.held_prompts.push({
      requested_mode,
      held_prompt_id: `held-${state.held_prompts_created}`,
      content,
      sender_label,
      selection_change: options.selection_change ?? null,
      sender_message_id: options.sender_message_id ?? null,
      sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
      sender: options.sender ?? null,
      recipient: options.recipient ?? null,
      snapshot_sent_at_unix_milliseconds:
        options.sent_at_unix_milliseconds ?? state.held_prompts_created,
      queue_reason,
      recovery_references: options.recovery_references ?? [],
    });
    return new PromptDeliveryQueued({ queue_position: state.held_prompts.length });
  }
  async record_message_to_owner(
    conversation_id: string,
    content: MessageContent,
    options: OwnerMessageOptions,
  ): Promise<void> {
    require_message_content(content);
    const state = this._conversations.get(conversation_id);
    if (!state) throw new Error('no such conversation');
    const sender_message_id = options.sender_message_id ?? null;
    if (sender_message_id !== null) {
      for (const observed of state.observations) {
        if (observed.sender_message_id !== sender_message_id) continue;
        if (
          observed.kind !== 'message_to_owner' ||
          !isDeepStrictEqual(
            [observed.content, observed.sender, observed.recipient],
            [content, options.sender, options.recipient],
          )
        )
          changedMessage();
        return;
      }
    }
    state.observations.push(
      new InMemoryConversationObservation({
        kind: 'message_to_owner',
        content,
        sender_label: options.sender_label,
        sender_message_id,
        sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
        sender: options.sender,
        recipient: options.recipient,
      }),
    );
  }
  async record_message_to_agent(
    conversation_id: string,
    content: MessageContent,
    options: AgentMessageOptions,
  ): Promise<void> {
    require_message_content(content);
    const state = this._conversations.get(conversation_id);
    if (!state) throw new Error('no such conversation');
    state.observations.push(
      new InMemoryConversationObservation({
        kind: 'message_to_agent',
        content,
        sender_label: options.sender_label,
        sender_message_id: options.sender_message_id ?? null,
        sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
        sender: options.sender,
        recipient: options.recipient,
      }),
    );
  }
  async interrupt(conversation_id: string): Promise<void> {
    const state = this._conversations.get(conversation_id);
    if (!state || !state.turn_is_running) return;
    state.turn_is_running = false;
    this._drain(state);
  }
  async held_prompts(conversation_id: string): Promise<readonly HeldPrompt[]> {
    const state = this._conversations.get(conversation_id);
    if (!state) return [];
    return state.held_prompts.map(
      (held) =>
        new HeldPrompt({
          held_prompt_id: held.held_prompt_id,
          requested_mode: held.requested_mode,
          content: held.content,
          sender_label: held.sender_label,
          sender_message_id: held.sender_message_id,
          sent_at_unix_milliseconds: held.snapshot_sent_at_unix_milliseconds,
          sender: held.sender,
          recipient: held.recipient,
          queue_reason: held.queue_reason,
          delivery_uncertain: false,
        }),
    );
  }
  async sender_message_ids_awaiting_outcome(conversation_id: string): Promise<ReadonlySet<string>> {
    const state = this._conversations.get(conversation_id);
    return new Set(
      state?.held_prompts.flatMap((message) =>
        message.sender_message_id ? [message.sender_message_id] : [],
      ) ?? [],
    );
  }
  async promote_held_prompt(
    conversation_id: string,
    held_prompt_id: string,
    mode: HeldPromptPromotionMode,
  ): Promise<HeldPromptPromotionFate | null> {
    const state = this._conversations.get(conversation_id);
    if (!state) return null;
    const position = state.held_prompts.findIndex((held) => held.held_prompt_id === held_prompt_id);
    if (position === -1) return null;
    const held = state.held_prompts[position];
    if (mode === 'steer' && held.selection_change !== null)
      return new PromptDeliveryQueued({ queue_position: position + 1 });
    state.held_prompts.splice(position, 1);
    let fate: HeldPromptPromotionFate;
    if (mode === 'send_now') {
      state.turn_is_running = false;
      fate = this._start_turn(state, held.content, held.sender_label, 'send_now', {
        ...held,
        recorded_messages: [held],
        recovery_references: [],
      });
    } else
      fate = this._steer(state, held.content, held.sender_label, {
        sender_message_id: held.sender_message_id,
        sent_at_unix_milliseconds: held.sent_at_unix_milliseconds,
        sender: held.sender,
        recipient: held.recipient,
      });
    if (fate instanceof PromptDeliveryRefused && mode === 'steer') {
      // A refused steer was not delivered. It waits where it was, as a direct steer does.
      state.held_prompts.splice(position, 0, { ...held, queue_reason: 'steer_refused' });
      this._drain(state);
      return new PromptDeliveryQueued({ queue_position: position + 1 });
    }
    if (fate instanceof PromptDeliveryRefused) {
      state.observations.push(
        new InMemoryConversationObservation({
          kind: 'prompt_delivery_refused',
          content: held.content,
          sender_label: held.sender_label,
          mode: mode === 'send_now' ? 'send_now' : 'steer',
          refusal_reason: fate.refusal_reason,
          sender_message_id: held.sender_message_id,
          sent_at_unix_milliseconds: held.sent_at_unix_milliseconds,
          sender: held.sender,
          recipient: held.recipient,
        }),
      );
      this._drain(state);
    }
    return fate;
  }
  async discard_held_prompt(conversation_id: string, held_prompt_id: string): Promise<boolean> {
    const state = this._conversations.get(conversation_id);
    if (!state) return false;
    const position = state.held_prompts.findIndex((held) => held.held_prompt_id === held_prompt_id);
    if (position === -1) return false;
    const [held] = state.held_prompts.splice(position, 1);
    this._observe_message(state, 'prompt_discarded', held);
    return true;
  }
  async kill_for_agent_reset(conversation_id: string): Promise<boolean> {
    await this.kill(conversation_id);
    return false;
  }
  async kill(conversation_id: string): Promise<void> {
    const state = this._conversations.get(conversation_id);
    if (!state) return;
    for (const held of state.held_prompts.splice(0))
      this._observe_message(state, 'prompt_discarded', held);
    state.turn_is_running = false;
  }
  async kill_for_restart(
    conversation_id: string,
    _ticket_id: string,
    finish: Parameters<ConversationSystem['kill_for_restart']>[2],
  ): Promise<void> {
    await this.kill(conversation_id);
    await finish(null);
  }
  async force_stop(conversation_id: string): Promise<boolean> {
    const state = this._conversations.get(conversation_id);
    if (state) state.turn_is_running = false;
    return true;
  }
  close_after_stop(conversation_id: string): void {
    const state = this._conversations.get(conversation_id);
    for (const held of state?.held_prompts.splice(0) ?? [])
      this._observe_message(state!, 'prompt_discarded', held);
  }
  async leave_removed_machine(conversation_id: string): Promise<readonly WaitingMessage[]> {
    const waiting = [...(this._conversations.get(conversation_id)?.held_prompts ?? [])];
    await this.kill(conversation_id);
    return waiting.flatMap(({ content, sender, sender_label }) =>
      sender?.kind === 'owner' ? [{ content, sender_label }] : [],
    );
  }
  /** This system has no programs, so only a running turn shows one. */
  agent_program_runs(conversation_id: string): Promise<boolean> {
    return this.is_running(conversation_id);
  }
  async is_running(conversation_id: string): Promise<boolean> {
    return this._conversations.get(conversation_id)?.turn_is_running === true;
  }
  async has_pending_permission_ask(): Promise<boolean> {
    return false;
  }
  async has_pending_user_input(): Promise<boolean> {
    return false;
  }

  complete_running_turn(conversation_id: string): void {
    const state = this._state(conversation_id);
    if (!state.turn_is_running) return;
    state.turn_is_running = false;
    this._drain(state);
  }
  arm_backend_write_failure(conversation_id: string): void {
    this._state(conversation_id).armed_backend_write_failure = true;
  }
  backend_prompt_writes(conversation_id: string): readonly InMemoryBackendPromptWrite[] {
    return [...(this._conversations.get(conversation_id)?.backend_session?.prompt_writes ?? [])];
  }
  backend_model(conversation_id: string): string | null {
    return this._conversations.get(conversation_id)?.backend_session?.model ?? null;
  }
  backend_reasoning_effort(conversation_id: string): string | null {
    return this._conversations.get(conversation_id)?.backend_session?.reasoning_effort ?? null;
  }
  observations(conversation_id: string): readonly InMemoryConversationObservation[] {
    return [...(this._conversations.get(conversation_id)?.observations ?? [])];
  }

  private _state(conversation_id: string): ConversationState {
    const state = this._conversations.get(conversation_id);
    if (!state) throw new Error(conversation_id);
    return state;
  }
  private _write_to_backend(
    state: ConversationState,
    content: MessageContent,
    sender_label: string,
    mode: PromptDeliveryMode,
    options: DeliveryOptions = {},
  ): BackendSession | PromptDeliveryRefused {
    if (state.armed_backend_write_failure)
      return new PromptDeliveryRefused({ refusal_reason: 'write_to_backend_failed' });
    const established = (state.backend_session ??= {
      prompt_writes: [],
      model: state.current_model,
      reasoning_effort: state.current_reasoning_effort,
    });
    const change = options.selection_change ?? null;
    const recorded = options.recorded_messages ?? [];
    if (change !== null) {
      state.current_model = established.model = change.model;
      state.current_reasoning_effort = established.reasoning_effort = change.reasoning_effort;
    }
    const role = state.resolved_start.role_materials;
    const composed =
      role !== null && !state.has_delivered_prompt
        ? prefix_message_content_text(content, role.role_text, '\n\n')
        : content;
    state.has_delivered_prompt = true;
    established.prompt_writes.push(
      new InMemoryBackendPromptWrite({
        content: sender_labeled_composed_message_content(composed, content, sender_label),
        sender_label,
        mode,
      }),
    );
    if (recorded.length > 0) {
      for (const message of recorded)
        this._observe_message(state, 'prompt_delivered', message, { mode });
    } else
      state.observations.push(
        new InMemoryConversationObservation({
          kind: 'prompt_delivered',
          content,
          sender_label,
          mode,
          sender_message_id: options.sender_message_id ?? null,
          sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
          sender: options.sender ?? null,
          recipient: options.recipient ?? null,
        }),
      );
    return established;
  }
  private _start_turn(
    state: ConversationState,
    content: MessageContent,
    sender_label: string,
    mode: PromptDeliveryMode,
    options: DeliveryOptions = {},
  ): PromptDeliveryStarted | PromptDeliveryRefused {
    const written = this._write_to_backend(state, content, sender_label, mode, options);
    if (written instanceof PromptDeliveryRefused) return written;
    state.turn_is_running = true;
    return new PromptDeliveryStarted();
  }
  private _steer(
    state: ConversationState,
    content: MessageContent,
    sender_label: string,
    options: DeliveryOptions = {},
  ): PromptDeliveryInjected | PromptDeliveryRefused {
    if (!state.turn_is_running)
      return new PromptDeliveryRefused({ refusal_reason: 'no_running_turn_to_steer_into' });
    // Steering never applies model changes. The send path queues those requests.
    const written = this._write_to_backend(state, content, sender_label, 'steer', {
      sender_message_id: options.sender_message_id,
      sent_at_unix_milliseconds: options.sent_at_unix_milliseconds,
      sender: options.sender,
      recipient: options.recipient,
      recovery_references: options.recovery_references,
    });
    return written instanceof PromptDeliveryRefused ? written : new PromptDeliveryInjected();
  }
  private _observe_message(
    state: ConversationState,
    kind: InMemoryConversationObservationKind,
    message: HeldMessage,
    extra: Partial<InMemoryConversationObservation> = {},
  ): void {
    state.observations.push(
      new InMemoryConversationObservation({
        kind,
        content: message.content,
        sender_label: message.sender_label,
        sender_message_id: message.sender_message_id,
        sent_at_unix_milliseconds: message.sent_at_unix_milliseconds,
        sender: message.sender,
        recipient: message.recipient,
        ...extra,
      }),
    );
  }
  private _drain(state: ConversationState): void {
    while (!state.turn_is_running && state.held_prompts.length > 0) {
      const run = leading_run_that_can_share_a_turn(state.held_prompts);
      state.held_prompts.splice(0, run.length);
      const held = run[0];
      const fate = this._start_turn(state, one_prompt_from(run), held.sender_label, 'queue', {
        ...held,
        recorded_messages: run,
        recovery_references: [],
      });
      if (fate instanceof PromptDeliveryRefused)
        for (const message of run)
          this._observe_message(state, 'prompt_delivery_refused', message, {
            mode: 'queue',
            refusal_reason: fate.refusal_reason,
          });
    }
  }
}
