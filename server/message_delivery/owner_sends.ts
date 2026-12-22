import { ownerReceipt } from '../core/authority/logic.ts';
import { answer_at_acceptance } from './acceptance.ts';
import { own_recipient_delivery } from './lifetime.ts';
import { OwnerSendRefusalReason, type OwnerSendOutcome } from './contracts.ts';
import {
  conversation_was_removed,
  message_from,
  request_digest,
  save_request,
  save_settled_message,
  type MessageRow,
} from './data/messages.ts';
import { MACHINE_UNAVAILABLE, refusal_code } from '../conversation/contracts.ts';
import { is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import type { Database } from '../core/database/contracts.ts';
import { OWNER, PlannerError, type Principal } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import type { ConversationSystem, NativeMessageOperation } from '../conversation/contracts.ts';
import type { OwnerSendBody } from '../conversation/http.ts';
import { conversation_link_lock, first_message_is_open } from '../runtime/conversation_start.ts';

export type OwnerSendTarget = { kind: 'chief' | 'manager' | 'ticket'; id: string };
type Delivery = { conversation_id: string | null; fate?: unknown } & Record<string, unknown>;

/** The cause of a send that failed before home held the message, from the error that stopped it. */
function refusal_for_error(error: unknown): Record<string, unknown> {
  const code = error instanceof PlannerError ? error.code : null;
  return {
    fate: 'refused',
    refusal_reason:
      code === 'conversation_save_failed'
        ? OwnerSendRefusalReason.conversation_save_failed
        : code === 'not_found'
          ? OwnerSendRefusalReason.recipient_unavailable
          : code === MACHINE_UNAVAILABLE
            ? OwnerSendRefusalReason.machine_unavailable
            : OwnerSendRefusalReason.refused_before_acceptance,
    reason: error instanceof Error ? error.message : String(error),
  };
}
/** The User's message with this ID. An ID that names another destination is not this message. */
function sent_message(
  database: Database,
  sender: Principal,
  target: OwnerSendTarget,
  message_id: string,
): MessageRow | null {
  const row = database.read((sql) => message_from(sql, message_id, sender));
  return row?.recipient_kind === target.kind && row.recipient_id === target.id ? row : null;
}
/** A repeat's answer: accepted while home still works on it, otherwise the final answer. */
function answer_of(row: MessageRow): Delivery {
  const { conversation_id, message_id } = row;
  return row.state === 'waiting' || row.state === 'sending'
    ? { conversation_id, fate: 'accepted', message_id }
    : { conversation_id, ...(JSON.parse(row.outcome!) as Record<string, unknown>) };
}

/** The status read: one saved row, and never a lock. No row means that home never took it. */
export function owner_send_outcome(
  database: Database,
  target: OwnerSendTarget,
  message_id: string,
): OwnerSendOutcome | null {
  const row = sent_message(database, OWNER, target, message_id);
  if (row === null) return null;
  const answer = answer_of(row);
  const { conversation_id } = row;
  // The first message was refused, and home did not yet decide if its conversation stays.
  const undecided =
    (row.state === 'refused' || row.state === 'discarded') &&
    first_message_is_open(conversation_id);
  const pending = row.state === 'waiting' || row.state === 'sending' || undecided;
  const state = pending ? 'pending' : row.state;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    message_id,
    conversation_id,
    outcome: state,
    refusal_reason: state === 'refused' ? text(answer.refusal_reason) : null,
    refusal_code: state === 'refused' ? refusal_code(answer.refusal_code) : null,
    // A message withdrawn for editing names no reason, and its answer reads as refused.
    reason: ['refused', 'discarded'].includes(state) ? text(answer.reason) : null,
    conversation_removed: database.read((sql) => conversation_was_removed(sql, conversation_id)),
  };
}

type SendOperation = (
  body: OwnerSendBody,
  recording_receipt: NativeMessageOperation | null,
) => Promise<Delivery>;

/**
 * One request of the User. The answer comes at acceptance, and delivery continues. A repeat gets
 * the answer of the first request, so it never reaches another conversation.
 */
export function run_owner_send(
  database: Database,
  system: ConversationSystem,
  principal: Principal,
  target: OwnerSendTarget,
  body: OwnerSendBody,
  send: SendOperation,
): Promise<Delivery> {
  const message_id = body.sender_message_id;
  if (!ownerReceipt(principal) || message_id === null) return send(body, null);
  const { provided_fields, sender_label: _label, ...parsed } = body;
  const digest = request_digest(
    JSON.stringify({ ...parsed, sets_reasoning_effort: provided_fields.has('reasoning_effort') }),
  );
  // The lock ends at acceptance: the admission lease releases it, and so does the answer.
  return conversation_link_lock(`owner-send:${JSON.stringify([target.kind, target.id])}`).run(
    async () => {
      const previous = database.read((sql) => message_from(sql, message_id, principal));
      if (previous !== undefined) {
        if (sent_message(database, principal, target, message_id) === null)
          throw new HttpError(422, 'sender_message_id already names a different destination');
        if (previous.request_digest !== digest)
          throw new HttpError(422, 'sender_message_id already names a different message');
        return answer_of(previous);
      }
      // Shutdown joins the whole delivery.
      const deliver = (recording_receipt: NativeMessageOperation) =>
        own_recipient_delivery(system, async () => {
          try {
            return await send(body, recording_receipt);
          } catch (error) {
            // A home that stops did not refuse the message, so a repeat of it can still be accepted.
            if (!is_shutdown_business_cancellation(error))
              database.write(
                (tx) => {
                  if (message_from(tx, message_id, principal) === undefined)
                    save_settled_message(tx, {
                      message_id,
                      conversation_id: body.conversation_id,
                      recipient: target,
                      sender: principal,
                      state: 'refused',
                      outcome: refusal_for_error(error),
                      digest,
                    });
                },
                { changeSignal: 'silent' },
              );
            throw error;
          }
        });
      return answer_at_acceptance(deliver, {
        submission_id: message_id,
        in_admission: (tx, conversation_id) =>
          save_request(tx, conversation_id, message_id, digest),
        accepted: (conversation_id): Delivery => ({
          conversation_id,
          fate: 'accepted',
          message_id,
        }),
        before_acceptance: (delivered) => delivered,
        failure_label: 'accepted owner send failed',
      });
    },
  );
}
