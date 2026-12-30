import { ConnectionCardEventPayload } from '../../conversation/events.ts';
import type { ConversationEventPayload } from '../../conversation/events.ts';
import { connection_card_snapshot } from '../../conversation/record/codec.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { RequestCards, encoded } from '../../request_cards/delivery.ts';
import type { CardRow } from '../../request_cards/delivery.ts';
import { review_takes_questions_of } from '../../managers/supervisors.ts';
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
      ORDER BY created_at,rowid`,
    [conversation_id],
  );
}
export interface PendingSignIn {
  readonly card_id: string;
  readonly conversation_id: string;
  readonly service: string;
  readonly known_account_id: string | null;
  readonly created_at: number;
  /** Review can show a question of this conversation. */
  readonly is_live: number;
}
export function pending_sign_ins(sql: ReadSql): PendingSignIn[] {
  return sql.all<PendingSignIn>(
    `SELECT w.card_id,w.conversation_id,w.created_at,json_extract(w.body,'$.card.service') service,
        (SELECT a.account_id FROM connection_accounts a
          WHERE a.account_id=json_extract(w.body,'$.card.account_id')) known_account_id,
        ${review_takes_questions_of('w.conversation_id')} is_live
      FROM connection_cards w WHERE json_extract(w.body,'$.state')='pending'
        AND json_extract(w.body,'$.card.type')='sign_in' ORDER BY w.created_at,w.rowid`,
  );
}
/** Cards that wait, or whose agent can still use its "Allow once". */
export function open_cards(sql: ReadSql): ConnectionCardRow[] {
  return sql.all<ConnectionCardRow>(
    `SELECT * FROM connection_cards WHERE json_extract(body,'$.state')='pending'
      OR (json_extract(body,'$.state')='allowed_once'
        AND json_extract(body,'$.card.done_by')='agent' AND json_extract(body,'$.card.used')=0)
      ORDER BY created_at,rowid`,
  );
}
export function cards_in_state(
  sql: ReadSql,
  conversation_id: string,
  state: ConnectionCardRowBody['state'],
): ConnectionCardRowBody[] {
  return sql
    .all<ConnectionCardRow>(
      "SELECT * FROM connection_cards WHERE conversation_id=? AND json_extract(body,'$.state')=? ORDER BY created_at,rowid",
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
