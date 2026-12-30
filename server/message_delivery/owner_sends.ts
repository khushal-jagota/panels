import { ownerReceipt } from '../core/authority/logic.ts';
import {
  pages_answered_by,
  require_unanswered,
  save_page_answers,
  type AnsweredPage,
} from '../conversation/message_pages/data.ts';
import { finish_owner_messages } from '../conversation/record/data/read_mark.ts';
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
import type { ClientIdentity } from '../client_versions/contracts.ts';
import { refusal_has_push, stop_push_of_resent_reply } from '../notifications/refused_replies.ts';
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
          : code === 'page_answered'
            ? OwnerSendRefusalReason.page_answered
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
  const state = row.state === 'waiting' || row.state === 'sending' ? 'pending' : row.state;
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const pages =
    state === 'refused'
      ? ((answer.answers_pages as AnsweredPage[] | undefined) ??
        (answer.answers_page ? [answer.answers_page as AnsweredPage] : []))
      : state === 'uncertain'
        ? database.read((sql) => pages_answered_by(sql, message_id))
        : [];
  return {
    message_id,
    conversation_id,
    outcome: state,
    refusal_reason: state === 'refused' ? text(answer.refusal_reason) : null,
    refusal_code: state === 'refused' ? refusal_code(answer.refusal_code) : null,
    // A message withdrawn for editing names no reason, and its answer reads as refused.
    reason: ['refused', 'discarded'].includes(state) ? text(answer.reason) : null,
    conversation_removed:
      state !== 'refused'
        ? false
        : first_message_is_open(conversation_id)
          ? null
          : database.read((sql) => conversation_was_removed(sql, conversation_id)),
    ...(state === 'refused' && answer.saved_session_missing === true
      ? { saved_session_missing: true as const }
      : {}),
    ...(pages.length === 1
      ? { answers_page: pages[0] }
      : pages.length
        ? { answers_pages: pages }
        : {}),
    ...(database.read((sql) => refusal_has_push(sql, row.message_order, Date.now() / 1000))
      ? { refusal_has_push: true as const }
      : {}),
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
  client: ClientIdentity | null = null,
): Promise<Delivery> {
  const { sender_message_id: message_id, answers_page, owner_finished_sequences } = body;
  const pages = body.answers_pages ?? (answers_page ? [answers_page] : []);
  if (pages.length && body.conversation_id === null)
    throw new HttpError(422, 'an answer to a page needs its conversation');
  if (!ownerReceipt(principal) || message_id === null) return send(body, null);
  // An app update between two tries can add the name, and the message is still the same one.
  const { provided_fields, sender_label: _label, notification_name, ...parsed } = body;
  const notification_reply =
    notification_name && client?.kind === 'ios'
      ? { device_id: client.device_id, name: notification_name }
      : undefined;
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
            for (const page of pages)
              database.read((sql) => require_unanswered(sql, body.conversation_id!, page));
            return await send(body, { ...recording_receipt, notification_reply });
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
        in_admission: (tx, conversation_id) => {
          save_request(tx, conversation_id, message_id, digest);
          for (const page of pages) save_page_answers(tx, body.conversation_id!, page, message_id);
          // The screen that sent the reply can be gone when the home takes it.
          if (owner_finished_sequences && body.conversation_id !== null)
            finish_owner_messages(tx, body.conversation_id, {
              through: 0,
              sequences: owner_finished_sequences,
            });
          if (body.reconciles_sequence !== null)
            stop_push_of_resent_reply(tx, {
              conversation_id,
              sequence: body.reconciles_sequence,
            });
        },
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
