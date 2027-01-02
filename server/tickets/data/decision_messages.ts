import { DISCUSSION_RULE } from '../logic/discussion.ts';
import { actor_name } from '../../agent_identity/data.ts';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { validate_revision_guidance } from '../logic/admission.ts';

export function validate_request(message: string | null, proposal_id: number | bigint): void {
  if (message !== null) validate_revision_guidance(message);
  if ((typeof proposal_id !== 'bigint' && !Number.isInteger(proposal_id)) || proposal_id <= 0)
    throw new PlannerError('validation', 'proposal_id must be a positive integer');
}
function field_label(ticket: Ticket, field: string): string {
  return ticket.workflow.fields.find((value) => value.id === field)?.label ?? field;
}
export function note_text(
  sql: ReadSql,
  ticket: Ticket,
  options: {
    action: string;
    field: string;
    principal: Principal;
    message: string | null;
    proposal_id: number | bigint;
  },
): string {
  return (
    `${actor_name(sql, options.principal)} ${options.action} the ${field_label(ticket, options.field)} proposal #${options.proposal_id}` +
    (options.message ? ` with this note:\n${options.message}` : '.')
  );
}

export interface Decision {
  readonly operation_id: string;
  readonly decision: 'approve' | 'send_back';
  readonly field: string;
  readonly field_label: string;
  readonly proposal_id: number;
  readonly actor: Principal;
  readonly actor_label: string;
  readonly message: string | null;
  readonly attachment_count: number;
}

function applied_decision(
  sql: ReadSql,
  ticket: Ticket,
  condition: string,
  value: string | number,
): Decision | null {
  const row = sql.get<{
    operation_id: string;
    decision: Decision['decision'];
    field: string;
    actor_kind: Principal['kind'];
    actor_id: string;
    proposal_id: number | bigint;
    message: string | null;
    attachment_count: number | null;
  }>(
    "SELECT operation_id,actor_kind,actor_id,json_extract(receipt_json,'$.decision') AS decision," +
      "json_extract(command_json,'$.field') AS field,COALESCE(json_extract(command_json,'$.proposal_id')," +
      "json_extract(command_json,'$.expected_proposal_revision')) AS proposal_id," +
      "json_extract(command_json,'$.message') AS message,json_array_length(command_json,'$.attachments') AS attachment_count " +
      "FROM api_operations WHERE ticket_id=? AND json_extract(receipt_json,'$.outcome')='applied' " +
      `AND ${condition}=? ORDER BY proposal_id DESC,rowid DESC LIMIT 1`,
    [ticket.id, value],
  );
  if (row === undefined) return null;
  const actor = { kind: row.actor_kind, id: row.actor_id } as Principal;
  return {
    operation_id: row.operation_id,
    decision: row.decision,
    field: row.field,
    field_label: field_label(ticket, row.field),
    proposal_id: Number(row.proposal_id),
    actor,
    actor_label: actor_name(sql, actor),
    message: row.message || null,
    attachment_count: row.attachment_count ?? 0,
  };
}

export function read_decision(sql: ReadSql, ticket: Ticket, operation_id: string): Decision | null {
  return applied_decision(sql, ticket, 'operation_id', operation_id);
}

export function decision_on_proposal(
  sql: ReadSql,
  ticket: Ticket,
  proposal_id: number,
): Decision | null {
  return applied_decision(sql, ticket, "json_extract(command_json,'$.proposal_id')", proposal_id);
}

/** The newest decision that left the Ticket at its present Stage. */
export function latest_decision(sql: ReadSql, ticket: Ticket): Decision | null {
  return applied_decision(
    sql,
    ticket,
    "json_extract(receipt_json,'$.transition.stage')",
    ticket.stage,
  );
}

export function has_note(decision: Decision | null): decision is Decision {
  return decision !== null && (decision.message !== null || decision.attachment_count > 0);
}

const files_text = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

function decision_sentence(decision: Decision): string {
  return (
    `${decision.actor_label.replace(/^User$/, 'The User')} ` +
    `${decision.decision === 'approve' ? 'approved' : 'sent back'} ` +
    `the ${decision.field_label} proposal #${decision.proposal_id} with a note`
  );
}

/** Why a proposal was not filed. It holds every unread note, so the agent can read them here. */
export function not_filed_text(options: {
  ticket_id: string;
  wrong_stage: string | null;
  unread: readonly (Decision & { delivery: string; comes_after_turn: boolean })[];
  names_notes: boolean;
}): string {
  const { ticket_id, wrong_stage, unread, names_notes } = options;
  const start = `Not filed. ${wrong_stage ?? ''}`.trimEnd();
  const last = unread.at(-1);
  if (last === undefined) return start;
  const quote = ({ message }: Decision) =>
    message === null ? '' : `\n  ${message.replaceAll('\n', '\n  ')}`;
  const notes =
    unread.length === 1
      ? `${start} ${decision_sentence(last)}, and this proposal does not name it. Read the note:${quote(last)}`
      : `${start} This proposal does not name the last of these notes. Read them:\n` +
        unread.map((decision) => `${decision_sentence(decision)}:${quote(decision)}`).join('\n');
  const missing = unread.filter((decision) => decision.delivery !== 'delivered');
  const files = missing.reduce((count, decision) => count + decision.attachment_count, 0);
  if (names_notes && files === 0)
    return `${notes}\n${DISCUSSION_RULE} When filing, use --read-note ${last.proposal_id}.`;
  if (missing.some((decision) => !decision.comes_after_turn))
    return (
      `${notes}\n${files > 0 ? `The note has ${files_text(files)}. ` : ''}Its message did not arrive. ` +
      `Ask your supervisor for staff ticket restart-worker ${ticket_id}. It brings the note again.`
    );
  return files > 0
    ? `${notes}\nThe note has ${files_text(files)}, which ${files === 1 ? 'comes' : 'come'} in a message from Regular Staff. ` +
        'If it does not come, end your turn. The message then starts the next one.'
    : `${notes}\nEnd your turn. The message with this note then starts the next one.`;
}

/** What a supervisor hears of a note that no Worker gets, because the Ticket is Done. */
export function note_after_done_text(ticket: Ticket, decision: Decision): string {
  const files = decision.attachment_count
    ? `\nIt has ${files_text(decision.attachment_count)}. See Ticket \`${ticket.id}\`.`
    : '';
  return (
    `A note from ${decision.actor_label.replace(/^User$/, 'the User')} on finished work. ` +
    `Ticket \`${ticket.id}\` (${ticket.title}) is Done, and no Worker gets this note. ` +
    'You decide what to do with it: start new work, tell another agent, or do nothing. The note:' +
    `${decision.message === null ? '' : `\n${decision.message}`}${files}`
  );
}
