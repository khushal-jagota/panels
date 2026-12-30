/** Which messages have live HTML pages, and what the User answered on each page. */
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { canonical_principal } from '../../agent_identity/data.ts';
import type { Writers } from '../../agent_access/contracts.ts';
import { agent_of, message_page_writers } from '../../files/page_writers.ts';
import {
  may_hold_pages,
  message_pages,
  page_file_id,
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
  const page = saved_pages(sql, conversation_id, sequence)[place];
  if (!page) return null;
  return 'html' in page || message_page_places(sql, conversation_id, sequence).includes(place)
    ? page
    : null;
}
/** Names the kept copy where the home keeps who wrote it. */
export const copy_id_of = (conversation_id: string, page: MessagePageKey) =>
  `${conversation_id}/${page_file_id(page)}`;

/** The agent that sent the page, and each other agent that wrote its file. */
export function writers_of_message_page(
  sql: ReadSql,
  conversation_id: string,
  page: MessagePageKey,
): Writers {
  const agent = canonical_principal(sql, conversation_id);
  return (agent ? agent_of(agent) : [null]).flatMap((holder) =>
    holder ? message_page_writers(sql, holder, copy_id_of(conversation_id, page)) : [null],
  );
}

function saved_pages(sql: ReadSql, conversation_id: string, sequence: number): MessagePage[] {
  const event = sql.get<{ kind: ConversationEventPayload['kind']; payload: string }>(
    'SELECT kind,payload FROM conversation_events WHERE conversation_id=? AND sequence=?',
    [conversation_id, sequence],
  );
  return event === undefined
    ? []
    : pages_of_event(conversation_event_payload_from_canonical_json(event.kind, event.payload));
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
  page: AnsweredPage,
  message_id: string,
): void {
  require_unanswered(tx, conversation_id, page);
  // The page can name one message only. An uncertain one that loses it can still be sent again.
  tx.run(
    `UPDATE messages SET outcome=json_insert(json_insert(outcome,'$.answers_pages',json('[]')),'$.answers_pages[#]',json(?)) WHERE message_id=
      (SELECT message_id FROM conversation_message_pages WHERE conversation_id=? AND sequence=? AND place=?)`,
    [JSON.stringify(page), conversation_id, page.sequence, page.place],
  );
  tx.run(
    `INSERT INTO conversation_message_pages(conversation_id,sequence,place,answers,message_id) VALUES (?,?,?,?,?)
      ON CONFLICT(conversation_id,sequence,place) DO UPDATE SET answers=excluded.answers,message_id=excluded.message_id`,
    [conversation_id, page.sequence, page.place, JSON.stringify(page.fields), message_id],
  );
}
export function require_unanswered(sql: ReadSql, conversation_id: string, page: AnsweredPage) {
  if (!saved_pages(sql, conversation_id, page.sequence)[page.place])
    throw new PlannerError('validation', 'the message has no such page', {});
  const answer = read_page_answers(sql, conversation_id, page);
  if (answer === null) return;
  // The User can send the same answer again when nobody knows if the agent got it.
  const in_doubt = sql.get(
    `SELECT 1 FROM conversation_message_pages p JOIN messages m USING(message_id)
      WHERE p.conversation_id=? AND p.sequence=? AND p.place=? AND m.state='uncertain'`,
    [conversation_id, page.sequence, page.place],
  );
  if (!in_doubt || JSON.stringify(answer) !== JSON.stringify(page.fields))
    throw new PlannerError('page_answered', 'this page has its answer already', {});
}
/** An uncertain send can lose some or all of its pages to a retry. */
export function pages_answered_by(
  sql: ReadSql,
  message_id: string,
  previous?: string | null,
): AnsweredPage[] {
  const outcome =
    previous === undefined
      ? sql.get<{ outcome: string | null }>('SELECT outcome FROM messages WHERE message_id=?', [
          message_id,
        ])?.outcome
      : previous;
  const kept = JSON.parse(outcome ?? '{}');
  const pages: AnsweredPage[] =
    kept?.answers_pages ?? (kept?.answers_page ? [kept.answers_page] : []);
  for (const row of sql.all<MessagePageKey & { answers: string }>(
    'SELECT sequence,place,answers FROM conversation_message_pages WHERE message_id=? ORDER BY sequence,place',
    [message_id],
  ))
    pages.push({ sequence: row.sequence, place: row.place, fields: JSON.parse(row.answers) });
  return pages;
}
/** The agent never got this message, so its page takes an answer again. */
export function drop_page_answers(tx: TransactionSql, message_id: string): void {
  tx.run('UPDATE conversation_message_pages SET answers=NULL,message_id=NULL WHERE message_id=?', [
    message_id,
  ]);
}
