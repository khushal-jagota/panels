import type { Principal } from '../core/contracts.ts';
import type { AnsweredPage } from '../conversation/message_pages/data.ts';
import type { PromptDeliveryFate, RefusalCode } from '../conversation/contracts.ts';
export const DELIVERY_RETRY_DELAYS_MS = [1000, 4000] as const;
export class MessageRecordedToOwner {}
export class MessageAcceptedForDelivery {}
export interface MessageDeliveryResult {
  recipient: Principal;
  conversation_id: string | null;
  fate: PromptDeliveryFate | MessageRecordedToOwner | MessageAcceptedForDelivery;
}
/** What later happened to an owner message that home accepted, read from stored rows only. */
export interface OwnerSendOutcome {
  readonly message_id: string;
  readonly conversation_id: string | null;
  readonly outcome: 'pending' | 'delivered' | 'refused' | 'discarded' | 'uncertain';
  readonly refusal_reason: string | null;
  readonly refusal_code: RefusalCode | null;
  readonly reason: string | null;
  /**
   * Home removed the conversation that a first message made. No row there shows this refused
   * message. Null while home can still remove it.
   */
  readonly conversation_removed: boolean | null;
  /** Present when only a new conversation can continue. A retry cannot succeed. */
  readonly saved_session_missing?: true;
  /** The page that a refused or uncertain message answers. A retry must name it again. */
  readonly answers_page?: AnsweredPage;
  answers_pages?: AnsweredPage[];
  /** Present when the iPhone that sent this reply gets a push of the refusal. */
  readonly refusal_has_push?: true;
}
/**
 * Why home refused an owner message before it took custody. Each comes with its sentence in
 * the outcome's reason. Delivery refusals after custody keep the conversation's own reasons.
 */
export const OwnerSendRefusalReason = {
  /** The send itself was refused, for example a lifecycle fence or an invalid choice. */
  refused_before_acceptance: 'refused_before_acceptance',
  /** The recipient or its conversation no longer exists. */
  recipient_unavailable: 'recipient_unavailable',
  /** The recipient's machine can never join again: it has no machine credential. */
  machine_unavailable: 'machine_unavailable',
  conversation_save_failed: 'conversation_save_failed',
  /** The page has its one answer already, from this or another device. */
  page_answered: 'page_answered',
} as const;
export type OwnerSendRefusalReason =
  (typeof OwnerSendRefusalReason)[keyof typeof OwnerSendRefusalReason];
/** An upload admission writes only through its owning area's write door. */
export interface MessageAdmission {
  preflight(current_conversation_id: string | null): Promise<MessageDeliveryResult | null>;
  finish(fate: PromptDeliveryFate): void;
  abort_before_dispatch(): void;
}

export class RecipientDeliveryStale extends Error {}

/** One try to give one message to an agent. */
export interface MessageAttempt {
  readonly message_order: number;
  readonly attempt_id: string;
}
