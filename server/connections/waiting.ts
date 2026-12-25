/** The cards of Connections that wait for a person. Other areas ask here and never read the tables. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { ConnectionCardRowBody } from '../shared/conversationView.ts';
import { connection_cards, pending_cards } from './cards/data.ts';
import type { CredentialRequestRowBody } from './keys/requests/contracts.ts';
import { connection_key_requests } from './keys/requests/data.ts';

/** For a larger query. `conversation` is its column with the ID of the conversation. */
export const waits_for_a_person = (conversation: string): string =>
  ['connection_key_requests', 'connection_cards']
    .map(
      (table) =>
        `EXISTS(SELECT 1 FROM ${table} waiting WHERE waiting.conversation_id=${conversation}
          AND json_extract(waiting.body,'$.state')='pending')`,
    )
    .join(' OR ');

/** A database that an update did not reach yet has no such table. */
const has_tables = (sql: ReadSql): boolean =>
  sql.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='connection_key_requests'") !==
  undefined;

export function conversations_that_wait(sql: ReadSql, ids: Set<string>): Set<string> {
  if (ids.size === 0 || !has_tables(sql)) return new Set();
  // One parameter: server start names every conversation, past SQLite's parameter limit.
  const rows = sql.all<{ conversation_id: string }>(
    `SELECT value conversation_id FROM json_each(?) WHERE ${waits_for_a_person('value')}`,
    [JSON.stringify([...ids])],
  );
  return new Set(rows.map((row) => row.conversation_id));
}
export function waiting_key_request(
  sql: ReadSql,
  conversation_id: string,
): { request: CredentialRequestRowBody; created_at: number } | null {
  if (!has_tables(sql)) return null;
  const row = sql.get<{ body: string; created_at: number }>(
    "SELECT body,created_at FROM connection_key_requests WHERE conversation_id=? AND json_extract(body,'$.state')='pending' ORDER BY created_at,request_id LIMIT 1",
    [conversation_id],
  );
  return row
    ? {
        request: connection_key_requests.tables.decode(JSON.parse(row.body)),
        created_at: row.created_at,
      }
    : null;
}
export function waiting_card(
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
export function key_request_asker(
  sql: ReadSql,
  request_id: string,
): { kind: string; id: string } | undefined {
  return sql.get(
    'SELECT requester_kind AS kind, requester_id AS id FROM connection_key_requests WHERE request_id=?',
    [request_id],
  );
}
