import { read_payload } from './record/data/tool_results.ts';
/** What a screen or a command reads from a conversation, apart from its view. Each read is one
 * function of a connection and its input, so it can move to a reader thread as it is. A fact that
 * only the running server knows comes in with the input. An absent conversation reads as null. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { conversation_machine_waiting_reason } from '../machines/conversation_machine.ts';
import { accepted_unplaced_messages, read_queue } from '../message_delivery/data/messages.ts';
import { PromptQueueReason, type WorkspacePathPolicy } from './contracts.ts';
import type { ConversationEventKind, MessageToOwnerEventPayload } from './events.ts';
import { public_event } from './http/record.ts';
import { is_task_notice } from './logic/held_line.ts';
import type { ClientIdentity } from '../client_versions/contracts.ts';
import { gets_page_links, pages_as_file_links } from '../ios_compatibility/message_pages.ts';
import { message_content_json_entries, MessageText } from './message_content.ts';
import { message_page_places, read_page_answers } from './message_pages/data.ts';
import { current_attention } from './publication/attention.ts';
import { read_question, shown_of_each_kind } from './publication/questions.ts';
import { conversation_event_payload_from_canonical_json } from './record/codec.ts';
import { history_message_rows } from './views/routes.ts';

interface EventRow {
  conversation_id: string;
  sequence: number;
  kind: ConversationEventKind;
  payload: string;
  created_at: number;
}

/** How a conversation runs now, and what waits in it: its queue and its open questions. */
export function read_conversation_state(
  sql: ReadSql,
  input: {
    conversation_id: string;
    is_running: boolean;
    /** The backends that can take a message into a running turn. */
    steering_backends: readonly BackendInstanceId[];
    now_ms: number;
  },
) {
  const { conversation_id } = input;
  const record = sql.get<{
    machine_id: string;
    backend_key: BackendInstanceId;
    account_id: string;
    model: string | null;
    reasoning_effort: string | null;
    workspace_folder: string;
    workspace_path_policy: WorkspacePathPolicy;
    owner_read_through_sequence: number;
  }>(
    'SELECT machine_id,backend_key,account_id,model,reasoning_effort,workspace_folder,workspace_path_policy,' +
      'owner_read_through_sequence FROM conversations WHERE conversation_id=?',
    [conversation_id],
  );
  if (record === undefined) return null;
  const attention = current_attention(sql, [conversation_id]).get(conversation_id);
  const waiting = shown_of_each_kind(attention);
  const permission = waiting.permission && read_question(sql, conversation_id, waiting.permission);
  const user_input = waiting.user_input && read_question(sql, conversation_id, waiting.user_input);
  return {
    conversation_id,
    machine_id: record.machine_id,
    backend_key: record.backend_key,
    account_id: record.account_id,
    supports_steer: input.steering_backends.includes(record.backend_key),
    model: record.model,
    reasoning_effort: record.reasoning_effort,
    workspace_folder:
      record.workspace_path_policy === 'executor_default' ? null : record.workspace_folder,
    workspace_path_policy: record.workspace_path_policy,
    owner_read_through_sequence: record.owner_read_through_sequence,
    is_running: input.is_running,
    machine_waiting_reason: conversation_machine_waiting_reason(sql, conversation_id, input.now_ms),
    pending_messages: accepted_unplaced_messages(sql, conversation_id),
    held_prompts: read_queue(sql, conversation_id)
      .filter((message) => !is_task_notice(message))
      .map((message) => ({
        held_prompt_id: message.sender_message_id!,
        requested_mode: message.requested_mode,
        ...message_content_json_entries(message.content),
        sender_label: message.sender_label,
        sender_message_id: message.sender_message_id,
        sent_at_unix_milliseconds:
          message.sent_at_unix_milliseconds ?? message.accepted_at_unix_milliseconds,
        sender: message.sender ?? null,
        recipient: message.recipient ?? null,
        queue_reason: message.queue_reason ?? PromptQueueReason.requested,
        selection_change: message.selection_change,
      })),
    pending_permission_ask:
      permission?.kind === 'permission'
        ? {
            ask_id: permission.ask_id,
            title: permission.title,
            detail: permission.detail,
            ...(permission.reason && { reason: permission.reason }),
            options: permission.options,
          }
        : null,
    pending_user_input:
      user_input?.kind === 'user_input'
        ? {
            request_id: user_input.request_id,
            ...(user_input.can_decline ? { can_decline: true } : {}),
            questions: user_input.questions,
          }
        : null,
    /** Every open question, oldest first. The two fields above hold only the newest of each kind. */
    open_questions: (attention?.open_questions ?? []).map((question) =>
      read_question(sql, conversation_id, question),
    ),
  };
}

interface OwnerMessageRow {
  sequence: number;
  payload: string;
}

function owner_message(
  sql: ReadSql,
  conversation_id: string,
  { sequence, payload }: OwnerMessageRow,
  client: ClientIdentity | null,
) {
  const { content } = conversation_event_payload_from_canonical_json(
    'message_to_owner',
    payload,
  ) as MessageToOwnerEventPayload;
  const pages = message_page_places(sql, conversation_id, sequence);
  const answered = pages.filter((place) =>
    read_page_answers(sql, conversation_id, { sequence, place }),
  );
  if (gets_page_links(sql, client))
    return {
      sequence,
      ...(answered.length && { answered_pages: answered }),
      ...message_content_json_entries(
        pages_as_file_links({ conversation_id, sequence, pages }, content).map((piece) =>
          'text' in piece ? new MessageText(piece) : piece,
        ),
      ),
    };
  if (!pages.length) return { sequence, ...message_content_json_entries(content) };
  return {
    sequence,
    pages,
    ...(answered.length && { answered_pages: answered }),
    ...message_content_json_entries(content),
  };
}

/** The messages to the User from this sequence on, read or not, that the User did not reply to.
 * A reply can wait in the queue, where it has no sequence yet. */
export function read_unanswered_messages(
  sql: ReadSql,
  input: { conversation_id: string; from_sequence: number },
  client: ClientIdentity | null = null,
) {
  return sql
    .all<OwnerMessageRow>(
      `SELECT sequence,payload FROM conversation_events e
        WHERE conversation_id=? AND kind='message_to_owner' AND sequence>=?
        AND NOT EXISTS (SELECT 1 FROM conversation_events reply WHERE reply.conversation_id=e.conversation_id
          AND reply.kind='prompt' AND reply.sequence>e.sequence AND json_extract(reply.payload,'$.sender.kind')='owner')
        AND NOT EXISTS (SELECT 1 FROM messages reply WHERE reply.conversation_id=e.conversation_id
          AND reply.sender_kind='owner' AND reply.state IN ('waiting','sending')
          AND json_extract(reply.payload,'$.accepted_at_unix_milliseconds')>=e.created_at*1000)
        ORDER BY sequence`,
      [input.conversation_id, input.from_sequence],
    )
    .map((row) => owner_message(sql, input.conversation_id, row, client));
}

/** The messages to the User that the User did not finish, oldest first. */
export function read_unread_messages(
  sql: ReadSql,
  input: { conversation_id: string },
  client: ClientIdentity | null = null,
) {
  const mark = sql.get<{ owner_read_through_sequence: number; owner_finished_sequences: string }>(
    'SELECT owner_read_through_sequence,owner_finished_sequences FROM conversations WHERE conversation_id=?',
    [input.conversation_id],
  );
  if (mark === undefined) return null;
  return {
    owner_read_through_sequence: mark.owner_read_through_sequence,
    messages: sql
      .all<OwnerMessageRow>(
        "SELECT sequence,payload FROM conversation_events WHERE conversation_id=? AND kind='message_to_owner' " +
          'AND sequence>? AND sequence NOT IN (SELECT value FROM json_each(?)) ORDER BY sequence',
        [input.conversation_id, mark.owner_read_through_sequence, mark.owner_finished_sequences],
      )
      .map((row) => owner_message(sql, input.conversation_id, row, client)),
  };
}

/** One page of the notebook, oldest first: the newest events, those before a sequence, or those
 * after one. `message_rows` names the events that a conversation shows as messages. They cost more
 * than the events, so only a caller that draws them asks. */
export function read_history(
  sql: ReadSql,
  input: {
    conversation_id: string;
    after: number | null;
    before: number | null;
    limit: number;
    message_rows: boolean;
  },
) {
  const { conversation_id, after, before, limit } = input;
  const backend = sql.get<{ backend_key: BackendInstanceId }>(
    'SELECT backend_key FROM conversations WHERE conversation_id=?',
    [conversation_id],
  );
  if (backend === undefined) return null;
  const older = after === null;
  const rows = sql.all<EventRow>(
    'SELECT conversation_id,sequence,kind,payload,created_at FROM conversation_events ' +
      `WHERE conversation_id=? AND sequence${older ? '<' : '>'}? ORDER BY sequence ${older ? 'DESC' : 'ASC'} LIMIT ?`,
    [conversation_id, after ?? before ?? Number.MAX_SAFE_INTEGER, limit + 1],
  );
  const has_more = rows.length > limit;
  const page = rows.slice(0, limit);
  if (older) page.reverse();
  return {
    events: page.map((row) =>
      public_event(
        { ...row, payload: read_payload(sql, row, row.kind, row.payload) },
        backend.backend_key,
      ),
    ),
    ...(input.message_rows
      ? { message_rows: history_message_rows(sql, conversation_id, page) }
      : {}),
    has_more,
  };
}
