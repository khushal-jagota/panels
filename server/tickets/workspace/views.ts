import { cloud_view } from '../../cloud/view.ts';
import { createHash } from 'node:crypto';
import { reviewChoices } from '../logic/review_choices.ts';
import type { WorkspaceFieldBody, WorkspaceTicket } from '../../shared/ticketWorkspace.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { workflow_from_row } from '../../worker_types/store.ts';
import * as data from '../data/index.ts';
import { blocker_summary } from '../data/blocks.ts';
import { draft_of, outcome_of } from '../../draft_proposals/filing.ts';
import { is_draft } from '../logic/proposal_parts/contracts.ts';
import { filed_card, filed_text_sha256, live_pages, stage_of_field } from '../data/filed_texts.ts';
import {
  broken_ticket,
  github_wait,
  blocker_summary_json,
  review_conversations,
  ticket_json,
  ticket_machine_name,
} from '../views.ts';
import { read_decision } from '../data/decision_messages.ts';
import * as step_attempts from '../data/step_attempts.ts';
import { actor_name } from '../../agent_identity/data.ts';
import type { Principal } from '../../core/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { ticket_state } from './state.ts';

/** Who decided what in a stuck note, so the Ticket page names the decider, not the reader. */
function decision_of(sql: ReadSql, ticket: Ticket, operation_id: string) {
  const row = sql.get<{ command_json: string; actor_kind: Principal['kind']; actor_id: string }>(
    'SELECT command_json,actor_kind,actor_id FROM api_operations WHERE operation_id=? AND ticket_id=?',
    [operation_id, ticket.id],
  );
  if (row === undefined)
    return { decision: null, field_label: null, decided_by: null, decided_by_label: null };
  const command = JSON.parse(row.command_json) as {
    decision?: 'approve' | 'send_back';
    field?: string;
  };
  const decided_by = { kind: row.actor_kind, id: row.actor_id } as Principal;
  return {
    decision: command.decision ?? null,
    field_label:
      command.field === undefined
        ? null
        : (ticket.workflow.fields.find((field) => field.id === command.field)?.label ??
          command.field),
    decided_by,
    decided_by_label: actor_name(sql, decided_by),
  };
}

/**
 * Everything the Ticket page shows, except the text of settled stages. `held` is the `text_sha256`
 * of the long text that the reader has: the `body` and `card` of the proposal, and `field_values`.
 * If it is still current, `text_unchanged` says so and those keys are absent.
 */
export function workspace_ticket(
  sql: ReadSql,
  ticket_id: string,
  reader: Principal,
  held?: string,
): WorkspaceTicket {
  const broken = broken_ticket(sql, ticket_id);
  if (broken) return broken as unknown as WorkspaceTicket;
  const ticket = data.read_ticket(sql, ticket_id),
    definition = ticket.workflow,
    gate = definition.stages.find((s) => s.id === ticket.stage)?.gating_field;
  const detail: Record<string, unknown> = {
      ...ticket_json(ticket),
      ...github_wait(sql, ticket),
      machine_name: ticket_machine_name(sql, ticket),
      cloud: cloud_view(sql, ticket.machine_id),
    },
    pending = detail.pending_proposal as Record<string, unknown> | null,
    workflow = detail.workflow as { guidance?: string; stages: Record<string, unknown>[] };
  delete workflow.guidance;
  workflow.stages = workflow.stages.map(
    ({ instructions: _instructions, review_questions: _questions, structure: _parts, ...s }) => s,
  );
  const card = pending && read_card(sql, ticket, ticket.pending_proposal!.field, reader);
  const summary = blocker_summary(sql, ticket_id);
  const { body, ...proposal } = pending ?? {};
  const pages =
    pending && reader.kind === 'owner'
      ? live_pages(sql, ticket_id, ticket.pending_proposal!.field, ticket.pending_proposal!.body)
      : [];
  const proposal_text = pending && {
    body,
    ...(card ? { card: card.card } : {}),
    ...(pages.length && { pages }),
  };
  const field_values = gate ? { [gate]: ticket.field_values[gate] ?? '' } : {};
  const text_sha256 = createHash('sha256')
    .update(JSON.stringify([proposal_text, field_values]))
    .digest('hex');
  const unchanged = held === text_sha256;
  const { field_values: _values, ...facts } = detail;
  const approvals = detail.field_approvals as Ticket['field_approvals'];
  return {
    ...facts,
    field_approvals: Object.fromEntries(
      Object.entries(approvals).map(([field, approval]) => {
        const draft = approval.method === 'explicit_accept' && draft_of_field(sql, ticket, field);
        return [field, draft ? { ...approval, outcome: outcome_of(draft) } : approval];
      }),
    ),
    pending_proposal: pending && {
      ...proposal,
      ...(unchanged ? {} : proposal_text),
      ...drawn_draft(sql, ticket, ticket.pending_proposal!.field),
    },
    ...(unchanged ? { text_unchanged: true } : { field_values }),
    text_sha256,
    ...ticket_state(sql, ticket, summary.blocked),
    // Only the Ticket page reads this, to say that a recap it asked for is being written.
    recap_requested_at: sql.get<{ recap_requested_at: number | null }>(
      'SELECT recap_requested_at FROM tickets WHERE id=?',
      [ticket_id],
    )!.recap_requested_at,
    workflow,
    field_summaries: Object.fromEntries(
      sql
        .all<{ field: string; revision: number; byte_count: number }>(
          'SELECT field,revision,byte_count FROM ticket_workspace_fields WHERE ticket_id=? ORDER BY field',
          [ticket_id],
        )
        .map((r) => [r.field, { revision: String(r.revision), byte_count: r.byte_count }]),
    ),
    record_sha256: data.ticket_record_sha256(sql, ticket_id),
    blocked: summary.blocked,
    blocker_summary: blocker_summary_json(summary),
    sent_back_notes: Object.fromEntries(
      Object.entries(ticket.field_approvals).flatMap(([field, { sent_back }]) => {
        if (!sent_back) return [];
        const note = [
          read_decision(sql, ticket, sent_back.operation_id)?.message ?? '',
          ...(sent_back.note_files ?? []).map(
            ({ address, name, media_type }) =>
              (/^(image|video)\//.test(media_type) ? '!' : '') +
              `[${name.replace(/[\\[\]]/g, '\\$&')}](${address})`,
          ),
        ];
        return note.some(Boolean) ? [[field, note.filter(Boolean).join('\n\n')]] : [];
      }),
    ),
    review_conversations: review_conversations(sql, ticket_id),
    ...reviewChoices(ticket, reader),
    employee_configuration_editable: data.employee_configuration_editable(ticket),
    unresolved_decision_feedback: step_attempts
      .unresolved_notes(sql, ticket_id)
      .map((note) => ({ ...note, ...decision_of(sql, ticket, note.decision_id) })),
  } as unknown as WorkspaceTicket;
}
function draft_of_field(sql: ReadSql, ticket: Ticket, field: string) {
  const stage = stage_of_field(ticket.workflow, field);
  return stage && is_draft(stage) ? draft_of(sql, ticket.id, field) : null;
}
/** The web draws the message itself, with Send. */
export function drawn_draft(sql: ReadSql, ticket: Ticket, field: string): { draft?: string } {
  const draft = draft_of_field(sql, ticket, field);
  return draft ? { draft: draft.card_id } : {};
}
/** A Worker reads the parts of its card, and not how the card looks. */
export function read_card(sql: ReadSql, ticket: Ticket, field: string, reader: Principal) {
  const filed = filed_card(sql, ticket, field);
  return filed && reader.kind === 'ticket'
    ? { ...filed, card: { ...filed.card, design: null } }
    : filed;
}
export function field_revision(sql: ReadSql, ticket_id: string, field: string): string {
  const row = sql.get<{ workflow_json: string }>('SELECT workflow_json FROM tickets WHERE id=?', [
    ticket_id,
  ]);
  if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id });
  const definition = workflow_from_row(row);
  if (
    !definition.fields.some((f) => f.id === field) &&
    !sql.get('SELECT 1 FROM tickets,json_each(tickets.field_values) WHERE tickets.id=? AND key=?', [
      ticket_id,
      field,
    ])
  )
    throw new PlannerError('not_found', 'Ticket field not found', { field });
  const { revision = 0 } =
    sql.get<{ revision: number }>(
      'SELECT revision FROM ticket_workspace_fields WHERE ticket_id=? AND field=?',
      [ticket_id, field],
    ) ?? {};
  // The parts can change when the plain text does not: 1250 and 1,250 read the same.
  const parts = filed_text_sha256(sql, ticket_id, field);
  return parts ? `${revision}-${parts}` : String(revision);
}
export function workspace_field(
  sql: ReadSql,
  ticket_id: string,
  field: string,
  reader: Principal,
): WorkspaceFieldBody {
  const revision = field_revision(sql, ticket_id, field);
  const row = sql.get<{ value: string }>(
    'SELECT value FROM tickets,json_each(tickets.field_values) WHERE tickets.id=? AND key=?',
    [ticket_id, field],
  );
  // The field can be one that the workflow no longer has. Only a result with parts needs its Ticket.
  const has_parts = sql.get('SELECT 1 FROM ticket_filed_texts WHERE ticket_id=? AND field=?', [
    ticket_id,
    field,
  ]);
  const card = has_parts && read_card(sql, data.read_ticket(sql, ticket_id), field, reader);
  const draft = has_parts && drawn_draft(sql, data.read_ticket(sql, ticket_id), field);
  const value = row?.value ?? '';
  const pages =
    has_parts && reader.kind === 'owner' ? live_pages(sql, ticket_id, field, value) : [];
  return {
    ticket_id,
    field,
    revision,
    value,
    ...(card || {}),
    ...(pages.length && { pages }),
    ...(draft || {}),
  };
}
