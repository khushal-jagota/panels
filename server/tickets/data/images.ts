import type { ReadSql } from '../../core/database/contracts.ts';

export interface TicketImage {
  readonly manager_kind: string;
  readonly manager_id: string | null;
  readonly conversation_id: string | null;
  readonly linked_conversation_ids: readonly string[];
  readonly field_values: string;
  readonly pending_proposal: string | null;
  readonly ceiling_holder: string;
  readonly ceiling: string;
  readonly stage: string;
  readonly workflow_json: string;
  readonly updated_at: number;
  readonly integrity_error_reason: string | null;
}

export function read_ticket_image(sql: ReadSql, ticket_id: string): TicketImage | null {
  const row = sql.get<Omit<TicketImage, 'linked_conversation_ids'>>(
    'SELECT manager_kind,manager_id,conversation_id,field_values,pending_proposal,ceiling_holder,ceiling,stage,workflow_json,updated_at,integrity_error_reason FROM tickets WHERE id=?',
    [ticket_id],
  );
  if (row === undefined) return null;
  return {
    ...row,
    linked_conversation_ids: sql
      .all<{
        conversation_id: string;
      }>(
        'SELECT conversation_id FROM ticket_conversations WHERE ticket_id=? ORDER BY conversation_id',
        [ticket_id],
      )
      .map((link) => link.conversation_id),
  };
}
