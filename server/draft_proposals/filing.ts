/** The draft that a proposal names. All of it runs in the transaction of the Ticket change. */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { draft_row, drafts_in } from '../connections/drafts/data.ts';
import { drop_draft, read_draft } from '../connections/drafts/index.ts';
import type { Draft } from '../connections/drafts/index.ts';
import { view_of } from './views/index.ts';

/** The service said that it went out, or only the User did. */
export type DraftOutcome = 'sent' | 'said_sent';

const DRAFT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const refuse = (message: string) => new PlannerError('validation', message);
const word = (draft: Draft) => view_of(draft)?.word ?? 'message';

/** The draft is the last part of its stage, so a filed text ends with its ID. */
const CARD_ID = 'substr(filed_text,-36)';
/** Null when the field holds no draft yet. */
export function draft_of(sql: ReadSql, ticket_id: string, field: string): Draft | null {
  const row = sql.get<{ card_id: string }>(
    `SELECT ${CARD_ID} AS card_id FROM ticket_filed_texts WHERE ticket_id=? AND field=?`,
    [ticket_id, field],
  );
  return row && DRAFT_ID.test(row.card_id) ? read_draft(sql, row.card_id) : null;
}

/** The words of a filed message, for every reader that does not draw it. */
export function draft_words(sql: ReadSql, ticket_id: string, field: string): string {
  const draft = draft_of(sql, ticket_id, field);
  const view = draft && view_of(draft);
  const content = view?.read(draft!);
  return !content || typeof content === 'string' ? '' : view!.plain(content);
}

/** The newest draft of the same request. An old version of a proposal still shows its own. */
export function draft_for_ticket(sql: ReadSql, ticket_id: string, card_id: string): Draft {
  const { draft, requester_kind, requester_id } = draft_row(sql, card_id);
  if (requester_kind !== 'ticket' || requester_id !== ticket_id)
    throw new PlannerError('not_found', 'There is no such draft.');
  return draft.replaced_by ? draft_for_ticket(sql, ticket_id, draft.replaced_by) : draft;
}

/** Checks the draft that a Worker files, and gives the words of it that every reader gets. */
export function take_draft(
  tx: TransactionSql,
  o: { ticket_id: string; field: string; text: string },
): string {
  const card_id = o.text.trim();
  if (!DRAFT_ID.test(card_id))
    throw refuse(
      'Give only the ID of a saved draft. Save it with `panels service draft <account> <tool> --input-json <FILE>`, and file the ID that it prints.',
    );
  const last = draft_of(tx, o.ticket_id, o.field);
  if (last?.state === 'sent' || last?.state === 'unknown')
    throw refuse(
      last.state === 'sent'
        ? `The User sent this ${word(last)}. Do not file it again.`
        : `Nobody knows if the last ${word(last)} went out. Wait until the User says it in the proposal.`,
    );
  const { draft, requester_kind, requester_id } = draft_row(tx, card_id);
  if (requester_kind !== 'ticket' || requester_id !== o.ticket_id)
    throw refuse('Another agent saved this draft. Save your own with `panels service draft`.');
  if (draft.state !== 'waits')
    throw refuse('This draft cannot go out any more. Save it again with `panels service draft`.');
  const view = view_of(draft);
  if (!view)
    throw refuse(
      `A proposal cannot show ${draft.tool.tool} of ${draft.service_name}. It can show an email: use send_email or reply_to_thread of Gmail.`,
    );
  const content = view.read(draft);
  if (typeof content === 'string') throw refuse(content);
  if (last && last.card_id !== card_id) drop_draft(tx, last.card_id);
  return view.plain(content);
}

/** Only a press on Send approves a draft. */
export function require_outcome(
  sql: ReadSql,
  ticket_id: string,
  field: string,
  outcome: DraftOutcome | undefined,
): void {
  if (outcome) return;
  const draft = draft_of(sql, ticket_id, field);
  throw refuse(
    `This is ${draft && word(draft) === 'email' ? 'an email' : 'a message'}. Only the User can send it, on the web, with Send in this proposal. You can send it back.`,
  );
}
/** The words that the Worker gets with the approval. */
export const outcome_words = (outcome: DraftOutcome): string =>
  outcome === 'sent'
    ? 'It went out. Do not send it again.'
    : 'The User says that it went out. Do not send it again.';
export const outcome_of = (draft: Draft): DraftOutcome =>
  draft.sent_at === null ? 'said_sent' : 'sent';

/** The User sends it back, so this draft must never go out. Gives words for the Worker. */
export function end_returned_draft(tx: TransactionSql, ticket_id: string, field: string): string {
  const draft = draft_of(tx, ticket_id, field);
  if (!draft) return '';
  if (draft.state === 'sent') throw refuse('This went out already, so you cannot send it back.');
  drop_draft(tx, draft.card_id);
  return draft.state === 'unknown'
    ? 'Nobody knows if the last one went out. Ask the User before you write to the same people again.'
    : 'It did not go out.';
}

/** The proposal shows another draft of the same request. */
export function show_next_draft(
  tx: TransactionSql,
  ticket_id: string,
  field: string,
  card_id: string,
): void {
  tx.run(
    `UPDATE ticket_filed_texts SET filed_text=substr(filed_text,1,length(filed_text)-36)||?
      WHERE ticket_id=? AND field=?`,
    [card_id, ticket_id, field],
  );
}

/** The drafts of proposals that wait now. A damaged Ticket cannot be read, so it is left out. */
function waiting_drafts(
  sql: ReadSql,
  states: readonly Draft['state'][],
): { ticket_id: string; draft: Draft }[] {
  const waiting = new Map(
    sql
      .all<{ ticket_id: string; card_id: string }>(
        `SELECT ticket_id,${CARD_ID} AS card_id FROM ticket_filed_texts JOIN tickets ON id=ticket_id
          WHERE integrity_error_reason IS NULL AND CASE WHEN json_valid(pending_proposal)
            THEN json_extract(pending_proposal,'$.field')=field ELSE 0 END`,
      )
      .filter(({ card_id }) => DRAFT_ID.test(card_id))
      .map(({ ticket_id, card_id }) => [card_id, ticket_id]),
  );
  if (!waiting.size) return [];
  return drafts_in(sql, states, { card_ids: [...waiting.keys()] }).map((draft) => ({
    ticket_id: waiting.get(draft.card_id)!,
    draft,
  }));
}
/** Each proposal that still waits, while its draft went out. */
export const sent_proposals = (sql: ReadSql) => waiting_drafts(sql, ['sent']);
/** Without its Ticket, nobody hears what happened to this message. */
export function require_no_open_sending(sql: ReadSql, id: string): void {
  const found = waiting_drafts(sql, ['sending', 'unknown']).find(
    ({ ticket_id }) => ticket_id === id,
  );
  if (!found) return;
  const { draft } = found;
  throw refuse(
    draft.state === 'sending'
      ? `The ${word(draft)} of this Ticket is going out now. Wait for the result, and then delete the Ticket.`
      : `Nobody knows if the ${word(draft)} of this Ticket went out. Say it in the proposal first, or send the proposal back. Then delete the Ticket.`,
  );
}
/** A Worker saved these a day ago or more, and no proposal shows them. */
export function drop_unused_drafts(tx: TransactionSql, now: number): void {
  for (const { card_id } of drafts_in(tx, ['waits', 'failed', 'ended'], {
    created_until: now - 24 * 60 * 60,
  }))
    if (!tx.get(`SELECT 1 FROM ticket_filed_texts WHERE ${CARD_ID}=?`, [card_id]))
      drop_draft(tx, card_id);
}
