/** Which messages have live HTML pages, and what the User answered on each page. */
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import {
  may_hold_pages,
  message_pages,
  type MessagePage,
  type MessagePageKey,
} from '../../shared/message_pages.ts';
import type { ConversationEventPayload } from '../events.ts';
import { MessageText, type MessageContent } from '../message_content.ts';
import { conversation_event_payload_from_canonical_json } from '../record/codec.ts';

/** The name of each control on a page, with what the User chose or wrote there. */
export type PageAnswers = readonly (readonly [name: string, values: readonly string[]])[];
export interface AnsweredPage extends MessagePageKey {
  readonly fields: PageAnswers;
}

/** Only an agent writes live pages, in its reply or in its message to the User. */
export function pages_of_event(payload: ConversationEventPayload): MessagePage[] {
  if (payload.kind !== 'agent_message' && payload.kind !== 'message_to_owner') return [];
  const texts = text_pieces(payload.content);
  return texts.some(may_hold_pages) ? message_pages(texts) : [];
}
const text_pieces = (content: MessageContent) =>
  content.flatMap((piece) => (piece instanceof MessageText ? [piece.text] : []));

export function save_message_pages(
  tx: TransactionSql,
  conversation_id: string,
  sequence: number,
  payload: ConversationEventPayload,
): void {
  for (const place of pages_of_event(payload).keys())
    tx.run(
      'INSERT INTO conversation_message_pages(conversation_id,sequence,place) VALUES (?,?,?)',
      [conversation_id, sequence, place],
    );
}

export const message_page_places = (sql: ReadSql, conversation_id: string, sequence: number) =>
  sql
    .all<{ place: number }>(
      'SELECT place FROM conversation_message_pages WHERE conversation_id=? AND sequence=? ORDER BY place',
      [conversation_id, sequence],
    )
    .map(({ place }) => place);

export function read_message_page(
  sql: ReadSql,
  conversation_id: string,
  { sequence, place }: MessagePageKey,
): MessagePage | null {
  const event = sql.get<{ kind: ConversationEventPayload['kind']; payload: string }>(
    `SELECT kind,payload FROM conversation_events e WHERE conversation_id=? AND sequence=?
      AND EXISTS (SELECT 1 FROM conversation_message_pages p
        WHERE p.conversation_id=e.conversation_id AND p.sequence=e.sequence AND p.place=?)`,
    [conversation_id, sequence, place],
  );
  if (event === undefined) return null;
  return (
    pages_of_event(conversation_event_payload_from_canonical_json(event.kind, event.payload))[
      place
    ] ?? null
  );
}

/** "sequence:place" of each page that has its answer. */
export const answered_pages = (sql: ReadSql, conversation_id: string): string[] =>
  sql
    .all<MessagePageKey>(
      'SELECT sequence,place FROM conversation_message_pages WHERE conversation_id=? AND answers IS NOT NULL ORDER BY sequence,place',
      [conversation_id],
    )
    .map(({ sequence, place }) => `${sequence}:${place}`);

export function read_page_answers(
  sql: ReadSql,
  conversation_id: string,
  { sequence, place }: MessagePageKey,
): PageAnswers | null {
  const row = sql.get<{ answers: string | null }>(
    'SELECT answers FROM conversation_message_pages WHERE conversation_id=? AND sequence=? AND place=?',
    [conversation_id, sequence, place],
  );
  return row?.answers ? (JSON.parse(row.answers) as PageAnswers) : null;
}

/** The User can send a page from an older message too, so it can have no row yet. */
export function save_page_answers(
  tx: TransactionSql,
  conversation_id: string,
  { sequence, place, fields }: AnsweredPage,
): void {
  require_unanswered(tx, conversation_id, { sequence, place });
  tx.run(
    `INSERT INTO conversation_message_pages(conversation_id,sequence,place,answers) VALUES (?,?,?,?)
      ON CONFLICT(conversation_id,sequence,place) DO UPDATE SET answers=excluded.answers`,
    [conversation_id, sequence, place, JSON.stringify(fields)],
  );
}
export function require_unanswered(sql: ReadSql, conversation_id: string, page: MessagePageKey) {
  if (read_page_answers(sql, conversation_id, page) !== null)
    throw new PlannerError('page_answered', 'this page has its answer already', {});
}
