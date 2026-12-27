/** The cards of Connections that wait for a person. Other areas ask here and never read the tables. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { ConnectionCardRowBody } from '../shared/conversationView.ts';
import { connection_cards, pending_cards, pending_sign_ins } from './cards/data.ts';
import type { CredentialRequestRowBody } from './keys/requests/contracts.ts';
import { connection_key_requests } from './keys/requests/data.ts';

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
      WHERE json_extract(w.body,'$.state')='pending' ORDER BY w.created_at,w.card_id)`,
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

export interface SignInRows {
  /** The card that has the one row of its sign-in in Review, by conversation. */
  readonly rows: ReadonlyMap<string, string>;
  /** Every conversation that waits for a sign-in. */
  readonly waiting: ReadonlySet<string>;
}
export const NO_SIGN_IN_ROWS: SignInRows = { rows: new Map(), waiting: new Set() };
/**
 * One missing sign-in is one row in Review. The oldest chat that Review can show has it, but a
 * chat shows one thing, so a chat with a question or with another row leaves it to the next one.
 */
export function sign_in_rows(
  sql: ReadSql,
  has_open_question: (conversation_id: string) => boolean,
): SignInRows {
  if (!has_tables(sql)) return NO_SIGN_IN_ROWS;
  const cards = pending_sign_ins(sql);
  if (cards.length === 0) return NO_SIGN_IN_ROWS;
  const waiting = new Set(cards.map(({ conversation_id }) => conversation_id));
  const waits = connection_waits(sql, waiting);
  const free = new Set(
    [...waiting].filter((id) => !waits.get(id)!.question && !has_open_question(id)),
  );
  const groups = new Map<string, typeof cards>();
  for (const card of cards) {
    if (!card.is_live || !free.has(card.conversation_id)) continue;
    const key = JSON.stringify([card.service, card.known_account_id]);
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  const rows = new Map<string, string>();
  // A sign-in that few chats wait for goes first, so that a larger group does not take its chat.
  for (const group of [...groups.values()].sort((a, b) => a.length - b.length)) {
    const holder = group.find(({ conversation_id }) => !rows.has(conversation_id));
    if (holder) rows.set(holder.conversation_id, holder.card_id);
  }
  return { rows, waiting };
}
export type WaitingAsk = { readonly created_at: number } & (
  { readonly request: CredentialRequestRowBody } | { readonly card: ConnectionCardRowBody }
);
/** The one that a list shows for this chat. `sign_in_row` is the card that has a row in Review. */
export function first_waiting(
  sql: ReadSql,
  conversation_id: string,
  sign_in_row: string | null = null,
): WaitingAsk | null {
  if (!has_tables(sql)) return null;
  const requests = sql
    .all<{ body: string; created_at: number }>(
      "SELECT body,created_at FROM connection_key_requests WHERE conversation_id=? AND json_extract(body,'$.state')='pending' ORDER BY created_at,request_id LIMIT 1",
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
  return asks.sort((a, b) => goes_last(a) - goes_last(b) || a.created_at - b.created_at)[0] ?? null;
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
export function key_request_asker(
  sql: ReadSql,
  request_id: string,
): { kind: string; id: string } | undefined {
  return sql.get(
    'SELECT requester_kind AS kind, requester_id AS id FROM connection_key_requests WHERE request_id=?',
    [request_id],
  );
}
