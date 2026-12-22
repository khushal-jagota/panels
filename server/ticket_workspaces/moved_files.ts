/** What a machine must do first for a Ticket that moved to it, in a Worker start or a command run. */
import type { ReadSql } from '../core/database/contracts.ts';
import { awaited_ticket_files } from '../tickets/data/index.ts';

export function moved_files_request(
  sql: ReadSql,
  ticket_id: string,
): { bring_ticket_files?: true; move_id?: string; move_note?: string } {
  const awaited = awaited_ticket_files(sql, ticket_id);
  if (awaited === null) return {};
  return {
    bring_ticket_files: true,
    move_id: awaited.move_id,
    ...(awaited.move_note === null ? {} : { move_note: awaited.move_note }),
  };
}
