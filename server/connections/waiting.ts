/** The cards of Connections that wait for a person. Other areas ask here and never read the tables. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { ConnectionCardRowBody } from '../shared/conversationView.ts';
import { connection_cards, pending_cards, pending_sign_ins } from './cards/data.ts';
import type { CredentialRequestRowBody } from './keys/requests/contracts.ts';
import { connection_key_requests } from './keys/requests/data.ts';

export { with_words } from './cards/data.ts';

/** A database that an update did not reach yet has no such table. */
const has_tables = (sql: ReadSql): boolean =>
  sql.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='connection_key_requests'") !==
  undefined;

export interface ConnectionWait {
  /** Something else than a sign-in waits, and this chat alone can show it. */
  readonly question: boolean;
  /** The cards of the sign-ins that it waits for, oldest first. */
  readonly sign_ins: readonly string[];
}
/** The conversations that wait for a person. */
export function connection_waits(
  sql: ReadSql,
  ids: Iterable<string>,
): ReadonlyMap<string, ConnectionWait> {
  const waits = new Map<string, { question: boolean; sign_ins: string[] }>();
  // One parameter: server start names every conversation, past SQLite's parameter limit.
  const named = JSON.stringify([...new Set(ids)]);
  if (named === '[]' || !has_tables(sql)) return waits;
  const rows = sql.all<{ conversation_id: string; sign_in: string | null }>(
    `SELECT w.conversation_id,NULL sign_in FROM json_each(?) c
      CROSS JOIN connection_key_requests w ON w.conversation_id=c.value
      WHERE json_extract(w.body,'$.state')='pending'
    UNION ALL
    SELECT * FROM (SELECT w.conversation_id,
        CASE json_extract(w.body,'$.card.type') WHEN 'sign_in' THEN w.card_id END
      FROM json_each(?) c CROSS JOIN connection_cards w ON w.conversation_id=c.value
      WHERE json_extract(w.body,'$.state')='pending' ORDER BY w.created_at,w.rowid)`,
    [named, named],
  );
  for (const { conversation_id, sign_in } of rows) {
    const wait = waits.get(conversation_id) ?? { question: false, sign_ins: [] };
    waits.set(conversation_id, wait);
    if (sign_in === null) wait.question = true;
    else wait.sign_ins.push(sign_in);
  }
  return waits;
}

/** The card that Review shows for a sign-in, and the other conversations that wait for the same one. */
export interface ReviewSignIn {
  readonly card_id: string;
  readonly also_waiting: readonly string[];
}
export interface SignInRows {
  /** The sign-ins that Review shows for each conversation, oldest first. */
  readonly rows: ReadonlyMap<string, readonly ReviewSignIn[]>;
  /** Every conversation that waits for a sign-in. */
  readonly waiting: ReadonlySet<string>;
}
export const NO_SIGN_IN_ROWS: SignInRows = { rows: new Map(), waiting: new Set() };
/** One missing sign-in is one card in Review, with the first chat that asked and that Review can show. */
export function sign_in_rows(sql: ReadSql): SignInRows {
  if (!has_tables(sql)) return NO_SIGN_IN_ROWS;
  const cards = pending_sign_ins(sql);
  if (cards.length === 0) return NO_SIGN_IN_ROWS;
  const waiting = new Set(cards.map(({ conversation_id }) => conversation_id));
  const groups = new Map<string, typeof cards>();
  for (const card of cards) {
    if (!card.is_live) continue;
    const key = JSON.stringify([card.service, card.known_account_id]);
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  const rows = new Map<string, ReviewSignIn[]>();
  for (const [{ card_id, conversation_id }, ...others] of groups.values())
    rows.set(conversation_id, [
      ...(rows.get(conversation_id) ?? []),
      { card_id, also_waiting: others.map((other) => other.conversation_id) },
    ]);
  return { rows, waiting };
}
export type WaitingAsk = { readonly created_at: number } & (
  { readonly request: CredentialRequestRowBody } | { readonly card: ConnectionCardRowBody }
);
/**
 * What waits in this chat. The first one is what a list with room for one shows. `sign_in_row` is
 * the sign-in that such a list shows of this chat.
 */
export function waiting_asks(
  sql: ReadSql,
  conversation_id: string,
  sign_in_row: string | null = null,
): readonly WaitingAsk[] {
  if (!has_tables(sql)) return [];
  const requests = sql
    .all<{ body: string; created_at: number }>(
      "SELECT body,created_at FROM connection_key_requests WHERE conversation_id=? AND json_extract(body,'$.state')='pending' ORDER BY created_at,rowid",
      [conversation_id],
    )
    .map(({ body, created_at }) => ({
      request: connection_key_requests.tables.decode(JSON.parse(body)),
      created_at,
    }));
  const cards = pending_cards(sql, conversation_id).map(({ body, created_at }) => ({
    card: connection_cards.tables.decode(JSON.parse(body)),
    created_at,
  }));
  // The agent goes on while one of these waits, so a later question must not stay behind it. A
  // sign-in is the last, because another chat can show it.
  const goes_last = (ask: WaitingAsk): number => {
    if (!('card' in ask)) return 0;
    if (ask.card.card.type === 'sign_in') return ask.card.card_id === sign_in_row ? 2 : 3;
    return Number(['cloud_setup', 'command', 'subagent_ask'].includes(ask.card.card.type));
  };
  const asks: WaitingAsk[] = [...requests, ...cards];
  return asks.sort((a, b) => goes_last(a) - goes_last(b) || a.created_at - b.created_at);
}
/** An action that waits for a person. It alerts like the permission ask of an agent program. */
export function has_connection_permission_ask(sql: ReadSql, conversation_id: string): boolean {
  return (
    sql.get(
      `SELECT 1 FROM connection_cards WHERE conversation_id=?
        AND json_extract(body,'$.state')='pending'
        AND json_extract(body,'$.card.type') IN ('action','script','command','subagent_ask')`,
      [conversation_id],
    ) !== undefined
  );
}
export const has_key_request = (sql: ReadSql, conversation_id: string): boolean =>
  sql.get(
    `SELECT 1 FROM connection_key_requests WHERE conversation_id=?
      AND json_extract(body,'$.state')='pending'`,
    [conversation_id],
  ) !== undefined;
export function key_request_asker(
  sql: ReadSql,
  request_id: string,
): { kind: string; id: string } | undefined {
  return sql.get(
    'SELECT requester_kind AS kind, requester_id AS id FROM connection_key_requests WHERE request_id=?',
    [request_id],
  );
}
/** Null if there is no such card. */
export const connection_card = (sql: ReadSql, card_id: string): ConnectionCardRowBody | null =>
  sql.get('SELECT 1 FROM connection_cards WHERE card_id=?', [card_id])
    ? connection_cards.read(sql, card_id)
    : null;
/** Null if there is no such request. */
export const key_request = (sql: ReadSql, request_id: string): CredentialRequestRowBody | null =>
  sql.get('SELECT 1 FROM connection_key_requests WHERE request_id=?', [request_id])
    ? connection_key_requests.read(sql, request_id)
    : null;
/** Pending connection cards and key requests for review queue version checks. */
export function pending_review_ask_revisions(sql: ReadSql): {
  cards: Array<{ card_id: string; updated_at: number; body: string }>;
  requests: Array<{ request_id: string; updated_at: number; body: string }>;
} {
  if (!has_tables(sql)) return { cards: [], requests: [] };
  const cards = sql.all<{ card_id: string; updated_at: number; body: string }>(
    "SELECT card_id,updated_at,body FROM connection_cards WHERE json_extract(body,'$.state')='pending' ORDER BY card_id",
  );
  const requests = sql.all<{ request_id: string; updated_at: number; body: string }>(
    "SELECT request_id,updated_at,body FROM connection_key_requests WHERE json_extract(body,'$.state')='pending' ORDER BY request_id",
  );
  return { cards, requests };
}
