import type { ReadSql } from '../../../core/database/contracts.ts';

/** The last word of this conversation is a turn that failed without a sign-in of the home. */
export function sign_in_failure(
  sql: ReadSql,
  conversation_id: string,
): { readonly sequence: number; readonly failed_at: number } | null {
  const last = sql.get<{ sequence: number; failed_at: number; needed: number | null }>(
    `SELECT sequence,created_at AS failed_at,json_extract(payload,'$.sign_in_needed') AS needed
     FROM conversation_events INDEXED BY conversation_event_kind WHERE conversation_id=? AND kind IN ('prompt','turn_ended')
     ORDER BY sequence DESC LIMIT 1`,
    [conversation_id],
  );
  return last?.needed ? { sequence: last.sequence, failed_at: last.failed_at } : null;
}
