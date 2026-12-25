/** Drafts are rows of `connection_cards`, with a body of their own. No query for cards finds one. */
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { encoded } from '../../request_cards/delivery.ts';
import type { AskedTool } from '../contracts.ts';
import type { ConnectionCardRow } from '../cards/data.ts';

export type DraftState =
  | 'waits'
  | 'sending'
  | 'sent'
  /** The service refused it, or nothing left the home. It surely did not go out. */
  | 'failed'
  /** It possibly went out. */
  | 'unknown'
  /** Its account changed before the User sent it. It did not go out. */
  | 'ended'
  | 'dropped';
/** A copy of the home, because the connector keeps a file for one day only. */
export interface DraftFile {
  /** The ID in the input. */
  readonly file_id: string;
  readonly copy: string;
  readonly name: string;
  readonly byte_count: number;
}
export interface Draft {
  readonly kind: 'draft';
  readonly card_id: string;
  readonly service: string;
  readonly service_name: string;
  readonly account_id: string;
  readonly account_name: string | null;
  /** The person at the service, and the login. The same account can later belong to another person. */
  readonly provider_account_id: string | null;
  readonly connector_id: string | null;
  readonly tool: AskedTool;
  readonly input: Readonly<Record<string, unknown>>;
  readonly files: readonly DraftFile[];
  state: DraftState;
  /** Why it failed, ended, or is not known. */
  reason: string | null;
  sent_at: number | null;
  /** The next draft of the same request. */
  replaced_by: string | null;
}
type DraftRow = Pick<
  ConnectionCardRow,
  'conversation_id' | 'requester_kind' | 'requester_id' | 'created_at'
>;

const IS_DRAFT = "json_extract(body,'$.kind')='draft'";

export function draft_row(sql: ReadSql, card_id: string): DraftRow & { draft: Draft } {
  const row = sql.get<DraftRow & { body: string }>(
    `SELECT conversation_id,requester_kind,requester_id,created_at,body FROM connection_cards
      WHERE card_id=? AND ${IS_DRAFT}`,
    [card_id],
  );
  if (!row) throw new PlannerError('not_found', 'There is no such draft.');
  const { body, ...rest } = row;
  return { ...rest, draft: JSON.parse(body) as Draft };
}
export const read_draft = (sql: ReadSql, card_id: string): Draft => draft_row(sql, card_id).draft;

export function drafts_in(
  sql: ReadSql,
  states: readonly DraftState[],
  o: { account_id?: string; created_until?: number } = {},
): Draft[] {
  return sql
    .all<{ body: string }>(
      `SELECT body FROM connection_cards WHERE ${IS_DRAFT}
        AND json_extract(body,'$.state') IN (SELECT value FROM json_each(?))
        AND account_id=coalesce(?,account_id) AND created_at<=coalesce(?,created_at)`,
      [JSON.stringify(states), o.account_id ?? null, o.created_until ?? null],
    )
    .map(({ body }) => JSON.parse(body) as Draft);
}
export function insert_draft(tx: TransactionSql, draft: Draft, row: DraftRow): void {
  tx.run(
    `INSERT INTO connection_cards
      (card_id,conversation_id,requester_kind,requester_id,account_id,body,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`,
    [
      draft.card_id,
      row.conversation_id,
      row.requester_kind,
      row.requester_id,
      draft.account_id,
      encoded(draft),
      row.created_at,
      row.created_at,
    ],
  );
}
export function write_draft(tx: TransactionSql, draft: Draft): void {
  tx.run('UPDATE connection_cards SET body=?,updated_at=unixepoch() WHERE card_id=?', [
    encoded(draft),
    draft.card_id,
  ]);
}

/** A dropped draft never goes out. One that is sent, or that possibly went out, keeps its state. */
export function drop_draft(tx: TransactionSql, card_id: string): void {
  const draft = read_draft(tx, card_id);
  if (draft.state === 'sending')
    throw new PlannerError('already_running', 'This is going out now. Wait for the result.');
  if (draft.state === 'sent' || draft.state === 'unknown') return;
  draft.state = 'dropped';
  write_draft(tx, draft);
}
/** The server stopped during the sending. Nobody knows if the service did it. */
export function end_interrupted_drafts(tx: TransactionSql): void {
  if (!tx.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='connection_cards'")) return;
  for (const draft of drafts_in(tx, ['sending'])) {
    draft.state = 'unknown';
    draft.reason = 'Regular Staff stopped before an answer came.';
    write_draft(tx, draft);
  }
}
