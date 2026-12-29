import { isDeepStrictEqual } from 'node:util';
import {
  DEFAULT_DELIVERY_MODE,
  PromptDeliveryInjected,
  PromptDeliveryRefused,
  PromptDeliveryRefusalReason,
  PromptDeliveryStarted,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
} from '../contracts.ts';
import type { PromptDeliveryFate, PromptDeliveryMode, RefusalCode } from '../contracts.ts';
import {
  PromptDiscardedEventPayload,
  PromptDeliveryRefusedEventPayload,
  PromptDeliveryUncertainEventPayload,
  PromptEventPayload,
} from '../events.ts';
import type { ConversationEventPayload } from '../events.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import { text_message_content } from '../message_content.ts';
import type { Message } from './contracts.ts';
import type { ConversationState } from './state.ts';

export function same_message(message: Message, other: object, held = false): boolean {
  const prior = other as Partial<Message>;
  const references = prior.recovery_references;
  const fields = [
    'content',
    'sender_label',
    'sender',
    'recipient',
    ...(held ? ['selection_change'] : []),
  ] as (keyof Message)[];
  return (
    references?.length === message.recovery_references.length &&
    message.recovery_references.every(
      (reference, index) => reference.interruption_id === references[index].interruption_id,
    ) &&
    fields.every((key) => isDeepStrictEqual(message[key], prior[key] ?? null))
  );
}
/** Text that Regular Staff adds beside a message as it goes out. Nobody said it. */
export function dispatch_note(
  message: Message,
  note: Pick<Message, 'sender_message_id' | 'told_stages' | 'memory_pages'> & {
    readonly text: string;
  },
): Message {
  return {
    ...message,
    content: text_message_content(note.text),
    sender_label: 'Regular Staff',
    sender_message_id: note.sender_message_id,
    sent_at_unix_milliseconds: null,
    sender: null,
    recipient: null,
    owner_read_through_sequence: null,
    recording_receipt: null,
    recovery_references: [],
    selection_change: null,
    system_generated: true,
    dispatch_note: true,
    told_stages: note.told_stages,
    memory_pages: note.memory_pages,
    step_decisions: [],
  };
}
export function prompt_row(message: Message, mode: PromptDeliveryMode): PromptEventPayload {
  return new PromptEventPayload({ ...message, mode });
}
export function refused_row(
  message: Message,
  mode: PromptDeliveryMode,
  refusal_reason: PromptDeliveryRefusalReason,
  refusal_detail: string | null = null,
  saved_session_missing = false,
  refusal_code: RefusalCode | null = null,
): PromptDeliveryRefusedEventPayload {
  return new PromptDeliveryRefusedEventPayload({
    ...message,
    mode,
    refusal_reason,
    refusal_detail,
    saved_session_missing,
    refusal_code,
  });
}
/**
 * Home takes back a conversation when no agent took its first message. The person did not remove
 * the messages that wait there, so each one gets the refusal of the first.
 */
export function refused_with_first_message(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): PromptDeliveryRefusedEventPayload | null {
  if (!state.start_taken_back || message.sender?.kind !== 'owner') return null;
  const first = host.options.store.last_refusal(state.record.conversation_id);
  return (
    first &&
    refused_row(
      message,
      message.requested_mode ?? DEFAULT_DELIVERY_MODE,
      first.refusal_reason,
      first.refusal_detail,
      first.saved_session_missing,
      first.refusal_code,
    )
  );
}
export function uncertain_row(
  message: Message,
  mode: PromptDeliveryMode,
  failure_detail: string | null = null,
): PromptDeliveryUncertainEventPayload {
  return new PromptDeliveryUncertainEventPayload({ ...message, mode, failure_detail });
}
export function discarded_row(
  message: Message,
  suppression_reason: string | null = null,
  withdrawn_for_edit = false,
  edit_request: string | null = null,
) {
  return new PromptDiscardedEventPayload({
    ...message,
    suppression_reason,
    withdrawn_for_edit,
    edit_request,
  });
}
export function outcome_fate(payload: ConversationEventPayload): PromptDeliveryFate {
  if (payload instanceof PromptEventPayload) {
    return payload.mode === 'steer' ? new PromptDeliveryInjected() : new PromptDeliveryStarted();
  }
  if (payload instanceof PromptDeliveryUncertainEventPayload) return new PromptDeliveryUncertain();
  if (payload instanceof PromptDiscardedEventPayload && payload.suppression_reason) {
    return new PromptDeliverySuppressed({ reason: payload.suppression_reason });
  }
  return new PromptDeliveryRefused({
    refusal_reason:
      payload instanceof PromptDeliveryRefusedEventPayload
        ? payload.refusal_reason
        : PromptDeliveryRefusalReason.write_to_backend_failed,
  });
}
