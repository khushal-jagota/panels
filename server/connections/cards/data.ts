import { ConnectionCardEventPayload } from '../../conversation/events.ts';
import type { ConversationEventPayload } from '../../conversation/events.ts';
import { connection_card_snapshot } from '../../conversation/record/codec.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { RequestCards, encoded } from '../../request_cards/delivery.ts';
import type { CardRow } from '../../request_cards/delivery.ts';
import { card_words } from './logic/card_words.ts';
import type { ConnectionCardRowBody } from '../../shared/conversationView.ts';

export interface ConnectionCardRow extends CardRow {
  card_id: string;
  account_id: string | null;
  result: string | null;
}
export const connection_cards = new RequestCards<ConnectionCardRowBody, ConnectionCardRow>({
  cards: 'connection_cards',
  attempts: 'connection_card_delivery_attempts',
  key: 'card_id',
  missing: 'connection card not found',
  decode: (value) => with_words(connection_card_snapshot(value)),
  id: (body) => body.card_id,
  event: (body) => new ConnectionCardEventPayload({ card: with_words(body) }),
});
/** A change of the state of a card changes its words, so this runs last. */
export function with_words(body: ConnectionCardRowBody): ConnectionCardRowBody {
  return { ...body, words: card_words(body) };
}

export function insert_card(
  tx: TransactionSql,
  body: ConnectionCardRowBody,
  row: Omit<ConnectionCardRow, 'card_id' | 'body' | 'result' | 'updated_at'>,
): void {
  tx.run(
    `INSERT INTO connection_cards
      (card_id,conversation_id,requester_kind,requester_id,account_id,body,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`,
    [
      body.card_id,
      row.conversation_id,
      row.requester_kind,
      row.requester_id,
      row.account_id,
      encoded(body),
      row.created_at,
      row.created_at,
    ],
  );
}
export function pending_cards(
  sql: ReadSql,
  conversation_id: string | null = null,
): ConnectionCardRow[] {
  return sql.all<ConnectionCardRow>(
    `SELECT * FROM connection_cards WHERE json_extract(body,'$.state')='pending'
      AND conversation_id=coalesce(?,conversation_id)
      ORDER BY created_at,card_id`,
    [conversation_id],
  );
}
/** Cards that wait, or whose agent can still use its "Allow once". */
export function open_cards(sql: ReadSql): ConnectionCardRow[] {
  return sql.all<ConnectionCardRow>(
    `SELECT * FROM connection_cards WHERE json_extract(body,'$.state')='pending'
      OR (json_extract(body,'$.state')='allowed_once'
        AND json_extract(body,'$.card.done_by')='agent' AND json_extract(body,'$.card.used')=0)
      ORDER BY created_at,card_id`,
  );
}
export function pending_connection_card(
  sql: ReadSql,
  conversation_id: string,
): { card: ConnectionCardRowBody; created_at: number } | null {
  const row = pending_cards(sql, conversation_id)[0];
  return row
    ? { card: connection_cards.tables.decode(JSON.parse(row.body)), created_at: row.created_at }
    : null;
}
/** An action that waits for a person. It alerts like the permission ask of an agent program. */
export function has_connection_permission_ask(sql: ReadSql, conversation_id: string): boolean {
  return (
    sql.get(
      `SELECT 1 FROM connection_cards WHERE conversation_id=?
        AND json_extract(body,'$.state')='pending'
        AND json_extract(body,'$.card.type') IN ('action','script')`,
      [conversation_id],
    ) !== undefined
  );
}
export function cards_in_state(
  sql: ReadSql,
  conversation_id: string,
  state: ConnectionCardRowBody['state'],
): ConnectionCardRowBody[] {
  return sql
    .all<ConnectionCardRow>(
      "SELECT * FROM connection_cards WHERE conversation_id=? AND json_extract(body,'$.state')=? ORDER BY created_at",
      [conversation_id, state],
    )
    .map((row) => connection_cards.tables.decode(JSON.parse(row.body)));
}
export function save_result(tx: TransactionSql, card_id: string, result: string): void {
  tx.run('UPDATE connection_cards SET result=? WHERE card_id=?', [result, card_id]);
}
export function untold_unknown_cards(sql: ReadSql): Array<{ card_id: string }> {
  return sql.all(
    `SELECT card_id FROM connection_cards
      WHERE json_extract(body,'$.card.outcome')='unknown' AND json_extract(body,'$.delivery') IS NULL`,
  );
}
/** The server stopped during an approved action. Nobody knows if the service did it. */
export function reconcile_running_actions(
  tx: TransactionSql,
): ReadonlyMap<string, readonly ConversationEventPayload[]> {
  const events = new Map<string, ConversationEventPayload[]>();
  if (!tx.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='connection_cards'"))
    return events;
  const rows = tx.all<ConnectionCardRow>(
    "SELECT * FROM connection_cards WHERE json_extract(body,'$.card.outcome')='running'",
  );
  const now = tx.get<{ now: number }>('SELECT unixepoch() AS now')!.now;
  for (const row of rows) {
    const body = connection_cards.tables.decode(JSON.parse(row.body));
    if (body.card.type !== 'action') continue;
    body.card.outcome = 'unknown';
    const event = connection_cards.update(tx, body, now);
    events.set(row.conversation_id, [...(events.get(row.conversation_id) ?? []), event]);
  }
  return events;
}
