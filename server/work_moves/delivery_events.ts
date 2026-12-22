/** A queued recovery finishes only when the record commits its actual delivery outcome. */
import type { TransactionSql } from '../core/database/contracts.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import {
  PromptEventPayload,
  PromptDeliveryRefusedEventPayload,
  PromptDeliveryUncertainEventPayload,
  PromptDiscardedEventPayload,
} from '../conversation/events.ts';
import { apply } from '../tickets/core/apply.ts';
import { unread_move_note_ticket } from '../tickets/data/index.ts';
import { FIRST_MESSAGE_PREFIX } from '../message_delivery/data/moved_messages.ts';
import { read_active_operations, set_phase, write_operation } from './operations.ts';

export function observe_move_delivery(
  tx: TransactionSql,
  conversation_id: string,
  payloads: readonly ConversationEventPayload[],
  now_ms: number,
): void {
  // Each accepted prompt goes to a Worker that runs, and its first one has the note of the move.
  if (payloads.some((payload) => payload instanceof PromptEventPayload)) {
    const ticket_id = unread_move_note_ticket(tx, conversation_id);
    if (ticket_id !== null)
      apply(tx, 'move_note_read', ticket_id, { now: Math.floor(now_ms / 1000) });
  }
  const outcome = payloads.find(
    (payload) =>
      (payload instanceof PromptEventPayload ||
        payload instanceof PromptDeliveryRefusedEventPayload ||
        payload instanceof PromptDeliveryUncertainEventPayload ||
        payload instanceof PromptDiscardedEventPayload) &&
      payload.sender_label === 'machine move' &&
      payload.sender_message_id?.startsWith(FIRST_MESSAGE_PREFIX),
  );
  if (!outcome) return;
  const error =
    outcome instanceof PromptEventPayload
      ? null
      : outcome instanceof PromptDeliveryRefusedEventPayload
        ? `The new conversation refused the recovery prompt: ${outcome.refusal_detail ?? outcome.refusal_reason}. Start a new conversation on the destination.`
        : outcome instanceof PromptDeliveryUncertainEventPayload
          ? 'Delivery of the recovery prompt is uncertain. Check the destination conversation before another move.'
          : 'The recovery prompt was discarded. Start a new conversation on the destination.';
  for (const operation of read_active_operations(tx)) {
    if (operation.finished_at_ms !== null) continue;
    const index = operation.items.findIndex(
      (item) => item.conversation_id === conversation_id && item.result === null,
    );
    if (index < 0) continue;
    const item = operation.items[index]!;
    item.result = {
      owner: item.owner,
      title: item.title,
      machine_id: operation.machine_id,
      moved: true,
      error,
      ...(item.note === undefined ? {} : { note: item.note }),
    };
    if (error === null) set_phase(operation, index, 'complete', now_ms);
    else set_phase(operation, index, 'failed', now_ms, 'delivery_failed');
    if (operation.items.every((item) => item.result !== null)) operation.finished_at_ms = now_ms;
    write_operation(tx, operation);
  }
}
