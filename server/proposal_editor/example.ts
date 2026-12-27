import type { ReadSql } from '../core/database/contracts.ts';
import { filed_card } from '../tickets/data/filed_texts.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { open_text_links } from '../tickets/logic/proposal_parts/addresses.ts';
import { without_part_marks } from '../tickets/logic/proposal_parts/plain_text.ts';
import type { ProposalStage, StageExample } from './contracts.ts';

/** The last approved result of a stage, for the card on the Worker type page. */
export function read_stage_example(sql: ReadSql, place: ProposalStage): StageExample {
  const newest = sql.all<{ id: string }>(
    'SELECT id FROM tickets WHERE worker_type=? AND integrity_error_reason IS NULL ORDER BY updated_at DESC,id',
    [place.worker_type],
  );
  // One Ticket at a time: the newest ones nearly always have the result, and a type can have thousands.
  for (const { id } of newest) {
    const field = sql.get<{ id: string }>(
      `SELECT json_extract(s.value,'$.gating_field') AS id FROM tickets t,json_each(t.workflow_json,'$.stages') s
        JOIN json_each(t.field_values) v ON v.key=json_extract(s.value,'$.gating_field')
        LEFT JOIN json_each(t.field_approvals) a ON a.key=v.key
        WHERE t.id=? AND ? IN (json_extract(s.value,'$.id'),json_extract(s.value,'$.repeats'))
          AND trim(coalesce(v.value,''))!='' AND coalesce(json_extract(a.value,'$.method'),'') NOT IN ('sent_back','failed')
        ORDER BY s.key DESC LIMIT 1`,
      [id, place.stage],
    )?.id;
    if (!field) continue;
    const ticket = read_ticket(sql, id);
    const filed = filed_card(sql, ticket, field);
    return filed
      ? { card: filed.card, text: null }
      : {
          card: null,
          text: without_part_marks(id, open_text_links(id, ticket.field_values[field]!)),
        };
  }
  return { card: null, text: null };
}
