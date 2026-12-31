/** The cards that a place shows or will show. */
import { randomBytes } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { CardSource } from './contracts.ts';

/**
 * `announced`: the line about waiting cards counted it. `wanted`: it goes out next. `answered`: the
 * User answered it here, and the place does not show the result yet.
 */
export type CardState = 'announced' | 'wanted' | 'posted' | 'answered' | 'settled';
export interface CardRow {
  readonly card_id: string;
  readonly identity: string;
  readonly source: CardSource;
  readonly state: CardState;
  readonly handle: string | null;
  /** The result that the place shows. */
  readonly result: string | null;
}
type StoredRow = Omit<CardRow, 'source'> & { source: string };
const COLUMNS = 'card_id,identity,source,state,handle,result';
const decoded = (row: StoredRow): CardRow => ({ ...row, source: JSON.parse(row.source) });

export function read_card(sql: ReadSql, place_id: string, card_id: string): CardRow | null {
  const row = sql.get<StoredRow>(
    `SELECT ${COLUMNS} FROM boss_chat_cards WHERE place_id=? AND card_id=?`,
    [place_id, card_id],
  );
  return row ? decoded(row) : null;
}
export const cards_in = (sql: ReadSql, place_id: string, state: CardState): CardRow[] =>
  sql
    .all<StoredRow>(
      `SELECT ${COLUMNS} FROM boss_chat_cards WHERE place_id=? AND state=? ORDER BY rowid`,
      [place_id, state],
    )
    .map(decoded);
export const cards_named = (
  sql: ReadSql,
  place_id: string,
  identities: readonly string[],
): CardRow[] =>
  sql
    .all<StoredRow>(
      `SELECT ${COLUMNS} FROM boss_chat_cards
        WHERE place_id=? AND identity IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
      [place_id, JSON.stringify(identities)],
    )
    .map(decoded);
export const known_identities = (sql: ReadSql, place_id: string): Set<string> =>
  new Set(
    sql
      .all<{ identity: string }>('SELECT identity FROM boss_chat_cards WHERE place_id=?', [
        place_id,
      ])
      .map(({ identity }) => identity),
  );
/** If a card that the User did not answer has all claims up to this one. */
export const open_claims = (sql: ReadSql, place_id: string, newest: number): boolean =>
  sql.get(
    `SELECT 1 FROM boss_chat_cards WHERE place_id=? AND json_extract(source,'$.kind')='claims'
      AND json_extract(source,'$.newest')>=? AND state NOT IN ('answered','settled')`,
    [place_id, newest],
  ) !== undefined;
export function add_card(
  tx: TransactionSql,
  place_id: string,
  card: { identity: string; source: CardSource; state: 'announced' | 'wanted' },
): void {
  // The ID is random, so a button from before a restore never fits a newer card.
  tx.run(
    `INSERT INTO boss_chat_cards(card_id,place_id,identity,source,state) VALUES(?,?,?,?,?)
      ON CONFLICT(place_id,identity) DO NOTHING`,
    [
      randomBytes(9).toString('base64url'),
      place_id,
      card.identity,
      JSON.stringify(card.source),
      card.state,
    ],
  );
}
/** A disconnect removes the rows, and then this changes nothing. */
export function change_card(
  tx: TransactionSql,
  card_id: string,
  change: Partial<Pick<CardRow, 'state' | 'handle' | 'result'>>,
): void {
  const entries = Object.entries(change);
  tx.run(
    `UPDATE boss_chat_cards SET ${entries.map(([column]) => `${column}=?`).join(',')} WHERE card_id=?`,
    [...entries.map(([, value]) => value), card_id],
  );
}
