/** What a line in a chat opens: the proposal as it was filed there, with the files of that time. */
import { conversation_event_payload_from_canonical_json } from '../../conversation/record/codec.ts';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { FiledProposalBody } from '../../shared/ticketWorkspace.ts';
import { live_pages } from '../data/filed_texts.ts';
import { read_ticket } from '../data/index.ts';
import type { CardValues } from '../logic/proposal_parts/contracts.ts';
import { drop_links, linked_files, move_links } from '../logic/proposal_parts/linked_files.ts';
import { without_part_marks } from '../logic/proposal_parts/plain_text.ts';
import { is_ended_round } from '../logic/rules/rounds.ts';
import { read_card } from './views.ts';

export function filed_proposal(
  sql: ReadSql,
  ticket_id: string,
  line: { readonly conversation_id: string; readonly sequence: number },
  reader: Principal,
): FiledProposalBody {
  const row = sql.get<{ payload: string; created_at: number; at: number }>(
    `SELECT payload,created_at,rowid AS at FROM conversation_events
     WHERE conversation_id=? AND sequence=? AND kind='proposal_filed'`,
    [line.conversation_id, line.sequence],
  );
  const filed =
    row && conversation_event_payload_from_canonical_json('proposal_filed', row.payload);
  if (filed?.kind !== 'proposal_filed' || filed.ticket_id !== ticket_id || !filed.text)
    throw new PlannerError('not_found', 'This line has no saved proposal.');
  const { text, field_label } = filed;
  const ticket = read_ticket(sql, ticket_id);
  const field = ticket.workflow.fields.find(({ label }) => label === field_label)?.id ?? '';
  const sent_back = ticket.field_approvals[field]?.sent_back;
  const pending = ticket.pending_proposal?.field === field ? ticket.pending_proposal : null;
  const with_copies = move_links(ticket_id, text, new Map(Object.entries(sent_back?.copies ?? {})));
  const is_present = (pending?.body ?? ticket.field_values[field]) === with_copies;
  // The copies belong to the last filing of a round. A person can edit an approved text, and its
  // line stays the newest.
  const is_replaced =
    !field ||
    (!is_present && (pending !== null || is_ended_round(ticket, field))) ||
    sql.get(
      `SELECT 1 FROM ticket_conversations c JOIN conversation_events e INDEXED BY conversation_event_kind USING(conversation_id)
       WHERE c.ticket_id=? AND e.kind='proposal_filed' AND json_extract(e.payload,'$.ticket_id')=c.ticket_id
         AND json_extract(e.payload,'$.field_label')=? AND (e.created_at,e.rowid)>(?,?) LIMIT 1`,
      [ticket_id, field_label, row!.created_at, row!.at],
    ) !== undefined;
  const linked = is_replaced ? text : with_copies;
  // Until the copies are there, no step can change the files.
  const files_without_copy =
    is_replaced || (sent_back && !sent_back.copies_due) ? linked_files(ticket_id, linked) : [];
  const open = (words: string) => drop_links(ticket_id, words, files_without_copy);
  const body = {
    value: without_part_marks(ticket_id, open(linked)),
    proposal_id: pending && !is_replaced ? Number(ticket.proposal_id) : null,
    files_without_copy,
  };
  if (is_replaced || !is_present) return body;
  const card = read_card(sql, ticket, field, reader)?.card;
  const pages = reader.kind === 'owner' ? live_pages(sql, ticket_id, field, linked) : [];
  return {
    ...body,
    ...(card && {
      card: {
        ...card,
        values: JSON.parse(JSON.stringify(card.values), (_key, value: unknown) =>
          typeof value === 'string' ? open(value) : value,
        ) as CardValues,
      },
    }),
    ...(pages.length && { pages }),
  };
}
