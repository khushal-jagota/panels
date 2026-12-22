/** The open questions of a conversation. The publication lists them once and every reader uses that. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { PendingAsk } from '../../../web/src/lib/navigation/contracts.ts';
import type { ConversationAttention, OpenQuestion } from '../contracts.ts';
import { conversation_event_payload_from_canonical_json } from '../record/codec.ts';
import type { ConversationEventKind } from '../events.ts';

/** The questions that a running turn holds in memory. */
export interface PendingTurn {
  readonly pending_permission_ask_ids: ReadonlySet<string>;
  readonly pending_user_input_questions: ReadonlyMap<string, unknown>;
  readonly answering_request_ids: ReadonlySet<string>;
}

/**
 * Each question that the running turn still waits on the User for, oldest first. An answer on its
 * way leaves its question open until the agent accepts it: a refused answer is no new question, so
 * it sends no new alert. Dangerous mode answers a permission that it claimed, so that one is open
 * only after Dangerous mode gave it back.
 */
export function open_questions(
  sql: ReadSql,
  conversation_id: string,
  turn: PendingTurn | null,
): readonly OpenQuestion[] {
  if (turn === null) return [];
  const permissions = turn.pending_permission_ask_ids;
  const inputs = turn.pending_user_input_questions;
  const answering = turn.answering_request_ids;
  if (permissions.size === 0 && inputs.size === 0 && answering.size === 0) return [];
  const rows = sql.all<OpenQuestion & { claimed: number }>(
    `SELECT CASE a.kind WHEN 'permission_asked' THEN 'permission' ELSE 'user_input' END AS kind,
       COALESCE(json_extract(a.payload,'$.ask_id'),json_extract(a.payload,'$.request_id')) AS request_id,
       a.sequence,a.created_at AS asked_at,
       json_extract(a.payload,'$.dangerous_mode_option_id') IS NOT NULL AND NOT EXISTS(
         SELECT 1 FROM conversation_events r WHERE r.conversation_id=a.conversation_id
           AND r.kind='dangerous_mode_released' AND r.sequence>a.sequence
           AND json_extract(r.payload,'$.ask_id')=json_extract(a.payload,'$.ask_id')) AS claimed
     FROM conversation_events a
     WHERE a.conversation_id=? AND a.kind IN ('permission_asked','user_input_requested')
       AND a.sequence>COALESCE((SELECT MAX(sequence) FROM conversation_events
         WHERE conversation_id=a.conversation_id AND kind='turn_ended'),0)
     ORDER BY a.sequence`,
    [conversation_id],
  );
  return rows
    .filter(
      (row) =>
        !row.claimed &&
        (answering.has(row.request_id) ||
          (row.kind === 'permission' ? permissions : inputs).has(row.request_id)),
    )
    .map(({ claimed: _, ...question }) => question);
}

/** The question that a screen shows. The next one takes its place when this one closes. */
export function shown_question(attention: ConversationAttention): OpenQuestion | null {
  return attention.open_questions.at(-1) ?? null;
}

/**
 * The newest open question of each kind. The status and the record carry both, because the iPhone
 * app reads a missing kind as proof that its unanswered question of that kind is gone.
 */
export function shown_of_each_kind(attention: ConversationAttention | undefined) {
  const newest = (kind: OpenQuestion['kind']) =>
    attention?.open_questions.findLast((question) => question.kind === kind) ?? null;
  return { permission: newest('permission'), user_input: newest('user_input') };
}

/** The words and choices of an open question, from the event that asked it. */
export function read_question(
  sql: ReadSql,
  conversation_id: string,
  question: OpenQuestion,
): PendingAsk {
  const row = sql.get<{ kind: ConversationEventKind; payload: string }>(
    'SELECT kind,payload FROM conversation_events WHERE conversation_id=? AND sequence=?',
    [conversation_id, question.sequence],
  );
  const asked = row && conversation_event_payload_from_canonical_json(row.kind, row.payload);
  if (asked?.kind === 'permission_asked')
    return {
      kind: 'permission',
      ask_id: asked.ask_id,
      title: asked.title,
      detail: asked.detail,
      options: asked.options.map((option) => ({
        option_id: option.option_id,
        label: option.label,
        option_kind: option.option_kind,
      })),
    };
  if (asked?.kind === 'user_input_requested')
    return {
      kind: 'user_input',
      request_id: asked.request_id,
      ...(asked.can_decline ? { can_decline: true } : {}),
      questions: asked.questions.map((item) => ({
        question_id: item.question_id,
        header: item.header,
        question: item.question,
        options: item.options.map((option) => ({
          label: option.label,
          description: option.description,
        })),
        multi_select: item.multi_select,
        allow_other: item.allow_other,
        ...(item.text_only ? { text_only: true } : {}),
      })),
    };
  throw new Error('An open question has no event that asked it');
}
