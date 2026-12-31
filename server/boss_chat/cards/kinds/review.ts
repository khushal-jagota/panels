/** A proposal of a Worker that waits for the User. */
import { randomUUID } from 'node:crypto';
import { AttachmentUploadService } from '../../../conversation/attachment_uploads/service.ts';
import { OWNER } from '../../../core/contracts.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import { apply } from '../../../tickets/core/apply.ts';
import { decision_on_proposal, type Decision } from '../../../tickets/data/decision_messages.ts';
import { read_ticket } from '../../../tickets/data/index.ts';
import { keep_files } from '../../files.ts';
import type { FormValues } from '../../place.ts';
import { ticket_link } from '../asker.ts';
import {
  NOT_WAITING,
  type CardKind,
  type CardResult,
  type CardServices,
  type SourceOf,
} from '../contracts.ts';
import { is_empty, paragraphs, words_form } from '../logic.ts';
import { proposal_content } from '../../content.ts';

export function review_kind(services: CardServices): CardKind<SourceOf<'proposal'>> {
  const { database, db_path, clock, origin } = services;
  async function decide(
    { ticket_id, field, proposal_id }: SourceOf<'proposal'>,
    decision: 'approve' | 'send_back',
    values: FormValues | null,
  ) {
    const { words = '', files = [] } = values?.note ?? {};
    const { conversation_id } = database.read((sql) => read_ticket(sql, ticket_id));
    const attachments = await keep_files(
      services,
      { kind: 'ticket', id: ticket_id, expected_conversation_id: conversation_id },
      files,
    );
    const command = {
      decision,
      field,
      proposal_id,
      ...(words.trim() ? { message: words } : {}),
      ...(attachments.length ? { attachments } : {}),
    };
    const { receipt } = database.write((tx) =>
      apply(
        tx,
        'decide',
        ticket_id,
        randomUUID(),
        command,
        OWNER,
        clock.nowUnix(),
        new AttachmentUploadService(database, db_path),
      ),
    );
    return receipt?.outcome === 'applied'
      ? ('done' as const)
      : { notice: receipt?.error?.message ?? 'Regular Staff did not take this decision.' };
  }
  return {
    async view({ ticket_id, field }) {
      const ticket = database.read((sql) => read_ticket(sql, ticket_id));
      const label = ticket.workflow.fields.find(({ id }) => id === field)?.label ?? field;
      const { text, files } = await proposal_content(
        services,
        ticket_id,
        ticket.pending_proposal?.body ?? '',
      );
      return {
        text: paragraphs(`**Review: ${label}** ${ticket_link(origin, ticket)}`, text),
        files,
        buttons: [
          { id: 'approve', label: 'Approve', look: 'yes' },
          { id: 'approve_words', label: 'Approve with words' },
          { id: 'send_back', label: 'Send back' },
        ],
        link: null,
      };
    },
    result: (sql, source) => result_of(sql, source),
    async press(source, button_id, values) {
      if (button_id === 'approve') return decide(source, 'approve', null);
      const send_back = button_id === 'send_back';
      if (!values)
        return {
          form: send_back
            ? words_form('Send back', 'Send back')
            : words_form('Approve with words', 'Approve'),
        };
      if (is_empty(values.note)) return { notice: 'Write some words, or add a file.' };
      return decide(source, send_back ? 'send_back' : 'approve', values);
    },
  };
}
function result_of(
  sql: ReadSql,
  { ticket_id, field, proposal_id }: SourceOf<'proposal'>,
): CardResult | null {
  if (!sql.get('SELECT 1 FROM tickets WHERE id=?', [ticket_id])) return NOT_WAITING;
  const ticket = read_ticket(sql, ticket_id);
  const decision = decision_on_proposal(sql, ticket, proposal_id);
  if (decision) return { text: decision_text(decision), final: true };
  if (!ticket.pending_proposal) return NOT_WAITING;
  return ticket.pending_proposal.field === field && Number(ticket.proposal_id) === proposal_id
    ? null
    : { text: 'A newer proposal took the place of this one.', final: true };
}
function decision_text({ decision, actor, actor_label, message, attachment_count }: Decision) {
  const by = actor.kind === 'owner' ? '' : ` by ${actor_label}`;
  const files =
    attachment_count === 1 ? '1 file' : attachment_count ? `${attachment_count} files` : '';
  const note = [message, files].filter(Boolean).join('\n');
  const done = decision === 'approve' ? 'Approved' : 'Sent back';
  return note ? `${done}${by}: ${note}` : `${done}${by}.`;
}
