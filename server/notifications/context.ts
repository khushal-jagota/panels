import { waiting_asks } from '../connections/waiting.ts';
import { shown_question } from '../conversation/activity.ts';
import type { ConversationAttention } from '../conversation/contracts.ts';
import { read_question } from '../conversation/publication/questions.ts';
import { visible } from '../shared/connection_answers.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { workflow_from_row } from '../worker_types/store.ts';
import { ConversationEventKind, MessageToOwnerEventPayload } from '../conversation/events.ts';
import { conversation_event_payload_from_canonical_json } from '../conversation/record/codec.ts';
import { message_content_text } from '../conversation/message_content.ts';
import type { NotificationMessage } from './contracts.ts';
import { message_preview, notification_label } from './logic/preview.ts';

function edge_context_json(sql: ReadSql, kind: string, id: string, type: string): string | null {
  if (!['awaiting_reply', 'awaiting_approval'].includes(type)) return null;
  const row = sql.get<{
    title: string;
    conversation_id: string | null;
    stage: string;
    workflow_json: string;
  }>(
    kind === 'ticket'
      ? 'SELECT title,conversation_id,stage,workflow_json FROM tickets WHERE id=?'
      : "SELECT i.title,a.conversation_id FROM managers i LEFT JOIN agents a ON a.agent_key='manager_'||i.id WHERE i.id=?",
    [id],
  );
  if (!row) return null;
  const context: { subject_label: string; stage_label?: string; message?: NotificationMessage } = {
    subject_label: notification_label(row.title),
  };
  if (type === 'awaiting_approval') {
    const stage = workflow_from_row(row).stages.find((stage) => stage.id === row.stage);
    if (!stage) throw new Error('notification stage is unavailable');
    context.stage_label = notification_label(stage.label);
  } else if (row.conversation_id !== null) {
    const message = sql.get<{ sequence: number; payload: string }>(
      "SELECT sequence,payload FROM conversation_events WHERE conversation_id=? AND kind='message_to_owner' ORDER BY sequence DESC LIMIT 1",
      [row.conversation_id],
    );
    if (message) {
      const payload = conversation_event_payload_from_canonical_json(
        ConversationEventKind.message_to_owner,
        message.payload,
      );
      if (!(payload instanceof MessageToOwnerEventPayload))
        throw new Error('notification message is unavailable');
      context.message = {
        sender_label: notification_label(payload.sender_label),
        preview: message_preview(message_content_text(payload.content)),
        reply: ['chief', 'manager', 'ticket'].includes(payload.sender.kind)
          ? {
              conversation_id: row.conversation_id,
              message_id: `${row.conversation_id}:${message.sequence}`,
              recipient_kind: payload.sender.kind,
              recipient_id: payload.sender.id,
            }
          : null,
      };
    }
  }
  return JSON.stringify(context);
}
export function optional_edge_context_json(
  sql: ReadSql,
  kind: string,
  id: string,
  type: string,
  urgent_message: string | null,
): string | null {
  const with_urgent = (context: string | null) =>
    urgent_message === null
      ? context
      : JSON.stringify({ ...(context === null ? {} : JSON.parse(context)), urgent_message });
  try {
    return with_urgent(edge_context_json(sql, kind, id, type));
  } catch (error) {
    console.warn(`Notification context unavailable; queued generic alert (${type})`, error);
    return with_urgent(null);
  }
}

/** Record the action when the ask arrives. Another ask can be first by delivery time. */
export function ask_context(
  sql: ReadSql,
  id: string | null | undefined,
  conversation: ConversationAttention | undefined,
  newSignIn: string | undefined,
  connectionPermission: boolean,
): string | null {
  const signIn =
    conversation?.review_ask?.kind === 'sign_in' ? conversation.review_ask.card_id : undefined;
  const question = shown_question(conversation?.open_questions ?? []);
  const permission =
    !newSignIn && (question ? question.kind === 'permission' : connectionPermission);
  const flags = signIn ? { sign_in: true } : permission ? { permission: true } : null;
  if (!id || (!newSignIn && question?.kind === 'user_input')) return flags && JSON.stringify(flags);
  try {
    let action: string | undefined;
    if (!newSignIn && question) {
      const ask = read_question(sql, id, question);
      if (ask.kind === 'permission') action = ask.title;
    } else {
      const cardId = newSignIn ?? signIn;
      const asks = waiting_asks(sql, id, cardId);
      const ask = cardId ? asks.find((a) => 'card' in a && a.card.card_id === cardId) : asks[0];
      if (ask)
        action = 'request' in ask ? 'Add a key from ' + ask.request.provider : ask.card.words.title;
    }
    if (action) return JSON.stringify({ ...flags, action: notification_label(visible(action)) });
  } catch {
    console.warn('Notification action unavailable. Queued a generic alert.');
  }
  return flags && JSON.stringify(flags);
}
