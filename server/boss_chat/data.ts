/** The saved row of each place, and what the conversations of The Boss hold for it. */
import { current_attention } from '../conversation/publication/attention.ts';
import type { ConversationEventKind, ConversationEventPayload } from '../conversation/events.ts';
import { conversation_event_payload_from_canonical_json } from '../conversation/record/codec.ts';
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
  readonly posted_sequence: number;
  readonly restored_at: number | null;
  readonly restore_told: number;
  readonly saved_text: string;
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
export function save_text(tx: TransactionSql, place_id: string, text: string | null): void {
  if (text === null) {
    tx.run('DELETE FROM boss_chat_places WHERE place_id=?', [place_id]);
    return;
  }
  const { conversation_id, sequence } = end_of_record(tx);
  tx.run(
    `INSERT INTO boss_chat_places VALUES(?,?,?,0,NULL,1,?)
      ON CONFLICT(place_id) DO UPDATE SET saved_text=excluded.saved_text`,
    [place_id, conversation_id, sequence, text],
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
  'dangerous_mode_released',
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
/**
 * The last message of the User to The Boss that was accepted before this event. The saved words
 * hold the time of acceptance, and they go after seven days.
 */
export function user_wrote_last_from(sql: ReadSql, prefix: string, event: BossEvent): boolean {
  const last = sql.get<{ message_id: string }>(
    // An event has whole seconds, and an answer can come in the second of its question.
    `SELECT message_id FROM messages WHERE recipient_kind=? AND sender_kind=? AND state<>'refused'
      AND COALESCE(json_extract(payload,'$.accepted_at_unix_milliseconds'),settled_at)<?
      ORDER BY message_order DESC LIMIT 1`,
    [CHIEF.kind, OWNER.kind, (event.created_at + 1) * 1000],
  );
  return last?.message_id.startsWith(prefix) ?? false;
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
/** The question that this event asks, while it waits for the User. */
export function waiting_question(sql: ReadSql, event: BossEvent): ConversationEventPayload | null {
  const { payload, conversation_id, sequence } = event;
  if (payload.kind === 'connection_card' || payload.kind === 'credential_request') {
    const [at, id] =
      payload.kind === 'connection_card'
        ? ['card', payload.card.card_id]
        : ['request', payload.request.request_id];
    // Each change is a new row, also one after which the card still waits. Only the first asks.
    const rows = sql.all<{ sequence: number; state: string }>(
      `SELECT sequence,json_extract(payload,'$.${at}.state') AS state FROM conversation_events
        WHERE conversation_id=? AND kind=?
        AND json_extract(payload,'$.${at}.${at === 'card' ? 'card_id' : 'request_id'}')=? ORDER BY sequence`,
      [conversation_id, payload.kind, id],
    );
    return rows[0]?.sequence === sequence && rows.at(-1)?.state === 'pending' ? payload : null;
  }
  const open = current_attention(sql, [conversation_id]).get(conversation_id)?.open_questions ?? [];
  // Dangerous mode gave the question back, so it waits from this event on.
  const asked = open.find((question) =>
    payload.kind === 'dangerous_mode_released'
      ? question.request_id === payload.ask_id
      : question.sequence === sequence,
  );
  if (asked === undefined) return null;
  return payload.kind === 'dangerous_mode_released'
    ? next_event(sql, { conversation_id, sequence: asked.sequence - 1 })!.payload
    : payload;
}
