/** The saved row of each place, and what the conversations of The Boss hold for it. */
import type { ConversationEventKind, ConversationEventPayload } from '../conversation/events.ts';
import type { RunChoice } from '../conversation/logic/run_choice.ts';
import { message_content_text } from '../conversation/message_content.ts';
import { conversation_event_payload_from_canonical_json } from '../conversation/record/codec.ts';
import { sender_event } from '../conversation/record/data/sender.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { CHIEF_AGENT_KEY, IS_CHIEF_CONVERSATION } from '../managers/supervisors.ts';
import { recipient_lifecycle } from '../message_delivery/data/lifecycles.ts';
import { message_row } from '../message_delivery/data/messages.ts';

/** Everything up to `sequence` is done. Null means that The Boss had no conversation yet. */
export interface Position {
  readonly conversation_id: string | null;
  readonly sequence: number;
}
export interface PlaceRow extends Position {
  readonly linked_at: number;
  readonly posted_sequence: number;
  readonly restored_at: number | null;
  readonly restore_told: number;
  readonly saved_text: string;
  /** The program, account and model that the User chose for the next message. */
  readonly next_choice: string | null;
}
export interface BossEvent {
  readonly conversation_id: string;
  readonly sequence: number;
  readonly created_at: number;
  readonly payload: ConversationEventPayload;
}

export const read_place = (sql: ReadSql, place_id: string): PlaceRow | undefined =>
  sql.get<PlaceRow>('SELECT * FROM boss_chat_places WHERE place_id=?', [place_id]);

export function current_conversation(sql: ReadSql): string | null {
  return (
    sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [CHIEF_AGENT_KEY],
    )?.conversation_id ?? null
  );
}
function end_of_record(sql: ReadSql): Position {
  return (
    sql.get<Position>(
      `SELECT conversation_id,latest_sequence AS sequence FROM conversations
        WHERE ${IS_CHIEF_CONVERSATION}
        ORDER BY conversation_id IS ? DESC,rowid DESC LIMIT 1`,
      [current_conversation(sql)],
    ) ?? { conversation_id: null, sequence: 0 }
  );
}
export function save_text(
  tx: TransactionSql,
  place_id: string,
  text: string | null,
  now: number,
): void {
  if (text === null) {
    tx.run('DELETE FROM boss_chat_places WHERE place_id=?', [place_id]);
    return;
  }
  const { conversation_id, sequence } = end_of_record(tx);
  tx.run(
    `INSERT INTO boss_chat_places VALUES(?,?,?,?,0,NULL,1,?,NULL)
      ON CONFLICT(place_id) DO UPDATE SET saved_text=excluded.saved_text`,
    [place_id, now, conversation_id, sequence, text],
  );
}
export function save_restore(tx: TransactionSql, place_id: string, restored_at: number): void {
  const { conversation_id, sequence } = end_of_record(tx);
  tx.run(
    `UPDATE boss_chat_places SET conversation_id=?,sequence=?,posted_sequence=0,restored_at=?,restore_told=0
      WHERE place_id=? AND restored_at IS NOT ?`,
    [conversation_id, sequence, restored_at, place_id, restored_at],
  );
}
export function save_choice(tx: TransactionSql, place_id: string, choice: RunChoice | null): void {
  tx.run('UPDATE boss_chat_places SET next_choice=? WHERE place_id=?', [
    choice && JSON.stringify(choice),
    place_id,
  ]);
}
export function next_choice(sql: ReadSql, place_id: string): RunChoice | null {
  const saved = read_place(sql, place_id)?.next_choice;
  return saved ? (JSON.parse(saved) as RunChoice) : null;
}
export function restore_is_told(tx: TransactionSql, place_id: string, restored_at: number): void {
  tx.run('UPDATE boss_chat_places SET restore_told=1 WHERE place_id=? AND restored_at=?', [
    place_id,
    restored_at,
  ]);
}
/** A new link can start while a post of the old one ends, so only the old position moves. */
export function move_position(
  tx: TransactionSql,
  place_id: string,
  from: Position,
  to: Position,
  posted: boolean,
): void {
  tx.run(
    `UPDATE boss_chat_places SET conversation_id=?,sequence=?,
      posted_sequence=CASE WHEN ? THEN ? WHEN conversation_id IS ? THEN posted_sequence ELSE 0 END
      WHERE place_id=? AND conversation_id IS ? AND sequence=?`,
    [
      to.conversation_id,
      to.sequence,
      posted ? 1 : 0,
      to.sequence,
      to.conversation_id,
      place_id,
      from.conversation_id,
      from.sequence,
    ],
  );
}

const REACHED_THE_USER = [
  'message_to_owner',
  'user_input_requested',
  'permission_asked',
  'credential_request',
  'connection_card',
] satisfies ConversationEventKind[];
const SHOWN = [
  ...REACHED_THE_USER,
  'turn_ended',
  'prompt_delivery_refused',
  'prompt_delivery_uncertain',
  'prompt_discarded',
] satisfies ConversationEventKind[];

export function next_event(sql: ReadSql, after: Position): BossEvent | null {
  const row = sql.get<
    Omit<BossEvent, 'payload'> & { kind: ConversationEventKind; payload: string }
  >(
    // Without its name, SQLite walks each tool call after this position.
    `SELECT conversation_id,sequence,created_at,kind,payload FROM conversation_events
      INDEXED BY conversation_event_kind WHERE conversation_id=? AND kind IN (${SHOWN.map(() => '?').join(',')}) AND sequence>?
      ORDER BY sequence LIMIT 1`,
    [after.conversation_id, ...SHOWN, after.sequence],
  );
  return row
    ? { ...row, payload: conversation_event_payload_from_canonical_json(row.kind, row.payload) }
    : null;
}
/** The conversation that The Boss started after this one. The present one has none. */
export function next_conversation(sql: ReadSql, after: string | null): string | null {
  if (after !== null && after === current_conversation(sql)) return null;
  return (
    sql.get<{ conversation_id: string }>(
      // This runs at each change signal, so it reads the identity of newer conversations only.
      `SELECT conversation_id FROM conversations
        WHERE rowid>COALESCE((SELECT rowid FROM conversations WHERE conversation_id=?),0)
        AND ${IS_CHIEF_CONVERSATION} ORDER BY rowid LIMIT 1`,
      [after],
    )?.conversation_id ?? null
  );
}
/** A message that an older link of the place took does not count for a new link. */
export interface LinkedAt {
  readonly place_id: string;
  readonly linked_at: number;
}
/**
 * If the last message of the User to The Boss came from this place. `before` is a time in whole
 * seconds. The saved words hold the time of acceptance, and they go after seven days.
 */
export function user_wrote_last_from(
  sql: ReadSql,
  { place_id, linked_at }: LinkedAt,
  before?: number,
): boolean {
  const last = sql.get<{ message_id: string; accepted_at: number }>(
    `SELECT message_id,accepted_at FROM (SELECT message_id,message_order,
        COALESCE(json_extract(payload,'$.accepted_at_unix_milliseconds'),settled_at) AS accepted_at
        FROM messages WHERE recipient_kind=? AND sender_kind=? AND state<>'refused')
      WHERE ? IS NULL OR accepted_at<? ORDER BY message_order DESC LIMIT 1`,
    // An answer can come in the second of its question.
    [CHIEF.kind, OWNER.kind, before ?? null, before === undefined ? null : (before + 1) * 1000],
  );
  return (
    last !== undefined &&
    last.message_id.startsWith(`${place_id}:`) &&
    last.accepted_at >= linked_at * 1000
  );
}
/**
 * The last text of a turn in which The Boss took a message from the place and then neither sent the
 * User a message nor opened a card.
 */
export function unsent_answer(
  sql: ReadSql,
  prefix: string,
  end: BossEvent,
): ConversationEventPayload | null {
  const { conversation_id, sequence } = end;
  const { asked } = sql.get<{ asked: number | null }>(
    `SELECT MAX(sequence) AS asked FROM conversation_events
      WHERE conversation_id=? AND kind='prompt' AND sequence<?
      AND substr(json_extract(payload,'$.sender_message_id'),1,?)=?
      AND sequence>COALESCE((SELECT MAX(sequence) FROM conversation_events
        WHERE conversation_id=? AND kind='turn_ended' AND sequence<?),0)`,
    [conversation_id, sequence, prefix.length, prefix, conversation_id, sequence],
  )!;
  if (asked === null) return null;
  const kinds = [...REACHED_THE_USER, 'agent_message'] satisfies ConversationEventKind[];
  const rows = sql.all<{ kind: ConversationEventKind; payload: string }>(
    `SELECT kind,payload FROM conversation_events INDEXED BY conversation_event_kind
      WHERE conversation_id=? AND kind IN (${kinds.map(() => '?').join(',')}) AND sequence>? AND sequence<?
      ORDER BY sequence`,
    [conversation_id, ...kinds, asked, sequence],
  );
  const last = rows.at(-1);
  return last && rows.every((row) => row.kind === 'agent_message')
    ? conversation_event_payload_from_canonical_json(last.kind, last.payload)
    : null;
}
/** A reset drops what waits. Any other drop is an act of the User on that message. */
export function was_dropped_by_reset(sql: ReadSql, conversation_id: string): boolean {
  return (
    conversation_id !== current_conversation(sql) || recipient_lifecycle(sql, CHIEF).retiring !== 0
  );
}
/** The home can put an uncertain message back in the queue, or learn later that it arrived. */
export function is_still_uncertain(
  sql: ReadSql,
  conversation_id: string,
  message_id: string,
): boolean {
  return message_row(sql, conversation_id, message_id)?.state === 'uncertain';
}
/** The words of a message of the User, as The Boss got them. */
export function words_of_message(
  sql: ReadSql,
  conversation_id: string,
  message_id: string,
): string | null {
  const event = sender_event(sql, conversation_id, message_id, 'DESC');
  const payload =
    event && conversation_event_payload_from_canonical_json(event.kind, event.payload);
  return payload && 'content' in payload ? message_content_text(payload.content) : null;
}
/** The changes of a message that The Boss has, oldest first. */
export const edits_of = (sql: ReadSql, message_id: string): string[] =>
  sql
    .all<{ message_id: string }>(
      `SELECT message_id FROM messages WHERE recipient_kind=? AND sender_kind=? AND state<>'refused'
        AND substr(message_id,1,?)=? ORDER BY message_order`,
      [CHIEF.kind, OWNER.kind, message_id.length + 6, `${message_id}:edit:`],
    )
    .map((row) => row.message_id);
