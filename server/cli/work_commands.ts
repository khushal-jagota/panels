import { CLI_COMMAND } from './command_name.ts';
import { skill_text } from '../skills/agent_text.ts';
import { resolve } from 'node:path';
import { CHIEF_LABEL, reviewerLabel } from '../shared/identity.ts';
import { agentReviewerChoice } from '../shared/agentReviewer.ts';
/** The HTTP-client commands used for Regular Staff work. Domain decisions stay on the server. */
import { worker_stage } from '../worker_types/guidance.ts';
import { questions_for_review } from '../tickets/logic/review_questions.ts';
import { model_name } from '../conversation/logic/model_name.ts';
import { capped_failure_text } from '../conversation/logic/backend_events.ts';
import type { WorkingAgents } from '../navigation/views/contracts.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import { comparison_files, upload_message_files } from './message_attachments.ts';
import { send_proposal_files } from './proposal_files.ts';
import { is_of_another } from '../files/cli/links.ts';
import { read_design_files, write_design_files } from './stage_designs.ts';
import { read_served_file } from '../files/cli/index.ts';
import { design_address } from '../tickets/logic/proposal_parts/addresses.ts';
import { filed_part_text } from '../tickets/logic/proposal_parts/filing.ts';
import type { FiledParts, ProposalStructure } from '../tickets/logic/proposal_parts/contracts.ts';
import type { CommandResult, Invocation } from './contracts.ts';
import { executor_client_settings } from '../core/environment.ts';
import {
  executor_request,
  kept_write_id,
  send,
  send_text,
  emit,
  fail_validation,
  json,
} from './http.ts';
import { read_json_input, read_named_file, read_text } from './input.ts';
import { part, parse_part_names, project_record, render_text } from './record_projection.ts';
import type { RecordParts } from './record_projection.ts';
import { numeric_value } from '../core/http/numeric_json.ts';
import { scalar_text as scalar } from './text.ts';
import { ticket_argument } from './parser.ts';
import { is_brief_field } from '../shared/workflow.ts';
import { recap_preview } from '../tickets/logic/recap.ts';
import { join_command, require_released_revision } from '../installation/join_command.ts';
import { need_counts_display, need_display } from './needs.ts';
import { senderName } from '../conversation/logic/sender_name.ts';
import { approvalEndsTicket } from '../tickets/logic/status_presentation.ts';
import { ticketStatusLabel as ticket_status_label } from '../tickets/logic/agent_status_words.ts';
import { response_field } from './response_field.ts';
import { CliFailure } from './errors.ts';
import { require_current_server } from './current_server.ts';
import type { HistoryMessageRows } from '../conversation/views/contracts.ts';
import type { MessageStatusOutcome } from '../message_delivery/status.ts';
import { follow_move } from './work_moves.ts';
import { account_name, with_account_names } from '../agent_accounts/cli/read.ts';
import {
  account_id_for,
  home_machine_id,
  reviewing_agent_id,
  use_reviewer_account_ids,
  use_ticket_account_ids,
} from '../agent_accounts/cli/names.ts';

type Body = Record<string, any>;
const quote = (value: string, slash = false): string => {
  const encoded = encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return slash ? encoded.replace(/%2F/g, '/') : encoded;
};
/** A field the response states, even as null. */
const has = (record: unknown, key: string): boolean =>
  record !== null && typeof record === 'object' && Object.hasOwn(record, key);
const drop_none = (body: Body): Body =>
  Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== null && value !== undefined),
  );
const lines = (rows: any[], format: (row: any) => string): string =>
  rows.length ? rows.map(format).join('\n') : '(none)';
const raw = (stdout: string): CommandResult => ({ exit_code: 0, stdout, stderr: '' });
const queue_reasons: Readonly<Record<string, string>> = {
  requested: 'Queued until the recipient is free',
  attachment: 'Queued until the current turn ends because this message has attachments',
  run_change: 'Queued until the recipient can change models',
  steer_refused: 'Queued because the active turn did not accept the message',
  command_needs_its_own_turn: 'Queued because the command needs its own turn',
  stop_unconfirmed: 'Queued because the agent did not confirm an earlier Stop',
};
const message_outcomes: Readonly<Record<MessageStatusOutcome, string>> = {
  pending: 'accepted for delivery',
  held: 'held for a later turn',
  waiting_for_machine: 'waiting for the recipient machine',
  preparing_files: 'preparing files on the recipient machine',
  delivered: 'delivered',
  refused: 'delivery refused',
  uncertain: 'delivery uncertain',
  discarded: 'discarded',
  recorded: 'recorded',
};
function message_status_text(data: Body, status: string, message_id: string): string {
  const reason =
    data.machine_waiting_reason ??
    (typeof data.queue_reason === 'string' ? queue_reasons[data.queue_reason] : undefined) ??
    data.reason ??
    (typeof data.refusal_reason === 'string'
      ? data.refusal_reason.replaceAll('_', ' ')
      : undefined);
  return `${status} · ${message_id}` + (typeof reason === 'string' ? ` · ${reason}` : '');
}
const now_seconds = () => Math.trunc(Date.now() / 1000);
/** `45s`, `20m`, `5h`, `3d`. */
function age_text(since: unknown): string {
  const age = Math.max(0, now_seconds() - Math.trunc(numeric_value(since)!));
  return age < 60
    ? `${age}s`
    : age < 3600
      ? `${Math.floor(age / 60)}m`
      : age < 86400
        ? `${Math.floor(age / 3600)}h`
        : `${Math.floor(age / 86400)}d`;
}
function format_recap(item: Body): string {
  const recap = scalar(item.recap);
  if (!recap.trim()) return 'no recap';
  let freshness =
    item.recap_updated_at != null
      ? `recap ${age_text(item.recap_updated_at)} old`
      : 'recap age unknown';
  if (item.recap_stage_changed) freshness += ', stage changed since';
  return `${recap_preview(recap)} (${freshness})`;
}
const plural = (count: unknown, one: string, many: string) =>
  `${scalar(count)} ${numeric_value(count) === 1 ? one : many}`;
/** Left-align each column of `rows` to its widest cell; the last column is not padded. */
function columns(rows: string[][]): string[] {
  const widths = rows[0]?.map((_, index) => Math.max(...rows.map((row) => row[index].length)));
  return rows.map((row) =>
    row
      .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index])))
      .join('  '),
  );
}
const ticket_id = (inv: Invocation, positional: string | null | undefined): string => {
  const value = ticket_argument(positional, inv.environment);
  if (value !== undefined) return value;
  return fail_validation(inv, 'ticket id required: pass it or set REGULAR_STAFF_TICKET_ID');
};
/** The caller's own record, from the identity Regular Staff put in its environment. */
type Caller = { kind: 'ticket' | 'reviewer' | 'manager'; id: string } | { kind: 'chief' } | null;
function caller(inv: Invocation): Caller {
  const actor = inv.environment.REGULAR_STAFF_ACTOR?.trim();
  const tid = inv.environment.REGULAR_STAFF_TICKET_ID?.trim();
  const mid = inv.environment.REGULAR_STAFF_MANAGER_ID?.trim();
  if (actor === 'chief') return { kind: 'chief' };
  if (actor === 'worker' && tid) return { kind: 'ticket', id: tid };
  // Its Ticket. Regular Staff knows the review from the conversation.
  if (actor === 'reviewer' && tid) return { kind: 'reviewer', id: tid };
  if (actor === 'manager' && mid) return { kind: 'manager', id: mid };
  return null;
}
const REPOSITORY_POLL_MS = 2_000;
function rerun_text(data: Body): string {
  const id = scalar(data.ticket_id);
  if (!data.step_queued)
    return `${id}: a proposal waits for review, so its command does not rerun.`;
  const waits = data.step_waits_for;
  return `${id}: its command reruns.${waits === null ? '' : ` It waits: ${scalar(waits)}`}`;
}
function own_ticket(inv: Invocation): string {
  const self = caller(inv);
  if (self?.kind === 'ticket') return self.id;
  return fail_validation(inv, 'this process has no Ticket identity (REGULAR_STAFF_TICKET_ID)', {
    no_route: 'Only the Worker of a Ticket can do this, from its own conversation.',
  });
}
async function approval_holder(
  inv: Invocation,
  value: string,
  machine_id: string | null,
): Promise<Principal> {
  const word = value.trim().toLowerCase();
  if (word === 'owner') return OWNER;
  if (word === 'chief') return CHIEF;
  // Older commands used "me" for the owner. Never silently reinterpret it as the caller.
  if (word === 'me')
    return fail_validation(inv, '"me" is no longer a holder word', {
      no_route:
        'Use --holder owner, --holder chief, or --holder MANAGER_ID for an eligible reviewer.',
    });
  if (value.includes('/')) {
    const agent = {
      kind: 'agent',
      id: await reviewing_agent_id(inv, value.trim(), machine_id),
    } as const;
    if (agentReviewerChoice(agent.id) === null)
      return fail_validation(inv, 'write an agent as BACKEND/MODEL/REASONING');
    return agent;
  }
  return { kind: 'manager', id: value.trim() };
}
const principal_text = (value: Body | null | undefined): string =>
  value == null
    ? 'none'
    : value.kind === 'manager'
      ? `Manager ${scalar(value.id)}`
      : value.kind === 'owner'
        ? 'User'
        : value.kind === 'chief'
          ? CHIEF_LABEL
          : value.kind === 'agent'
            ? `${reviewerLabel(value as Principal)} (${scalar(value.id)})`
            : scalar(value.kind);
/** Who reviews the proposal that waits, from the answer of the write that filed it. */
function review_notice(filed: Body): string {
  const stage = (filed.workflow as { stages: { id: string; label: string }[] }).stages.find(
    (s) => s.id === filed.filed_stage,
  )!;
  const holder = filed.ceiling_holder as Principal;
  const reviewer =
    holder.kind === 'manager'
      ? scalar(filed.manager_title)
      : `${holder.kind === 'owner' ? 'the ' : ''}${reviewerLabel(holder)}`;
  return `Your ${stage.label} went to ${reviewer} for review. They have been notified.`;
}
/** The paging facts, for a page that does not hold every match. */
function paging_lines(page: Body): string[] {
  const facts = `Returned ${scalar(page.return_count)} of ${scalar(page.match_count)} matches. Omitted ${scalar(page.omitted_before)} before and ${scalar(page.omitted_after)} after. Complete: ${scalar(page.complete ? 'yes' : 'no')}.`;
  const directions: string[] = [];
  if (numeric_value(page.omitted_before))
    directions.push('Use --offset 0 to start from the first match.');
  if (page.next_offset != null)
    directions.push(
      `Use --limit ${scalar(page.limit)} --offset ${scalar(page.next_offset)} for the next page.`,
    );
  return [facts, ...directions];
}
function paged(rows: string, page: Body): string {
  const result =
    numeric_value(page.match_count) === 0
      ? 'No matches.'
      : numeric_value(page.return_count) === 0
        ? 'No results at this offset.'
        : rows;
  return [result, ...paging_lines(page)].join('\n');
}
function record_parts(inv: Invocation, names: readonly string[]): string[] | null {
  try {
    return parse_part_names(names);
  } catch (error) {
    return fail_validation(inv, (error as Error).message);
  }
}
function emit_record(
  inv: Invocation,
  header: Body,
  parts: RecordParts,
  names: readonly string[],
  human_header: Body = header,
  review_questions: readonly string[] = [],
  last_field?: string,
): CommandResult {
  let projection: Body;
  const requested = record_parts(inv, names);
  try {
    projection = project_record(header, parts, requested);
    if (review_questions.length) projection.review_questions = review_questions;
  } catch (error) {
    const no_route = (requested ?? []).includes('rejection')
      ? `Revision feedback arrives in the Worker prompt. No ${CLI_COMMAND} command reads it.`
      : undefined;
    return fail_validation(inv, (error as Error).message, { no_route });
  }
  return emit(
    projection,
    inv.values.as_json,
    render_text(
      {
        ...projection,
        header:
          typeof human_header.employee_launch_model === 'string'
            ? {
                ...human_header,
                employee_launch_model: model_name(human_header.employee_launch_model),
              }
            : human_header,
      },
      requested ?? [...parts.keys()],
      last_field,
    ),
  );
}
const TICKET_HEADER_KEYS = [
  'id',
  'title',
  'worker_type',
  'machine_id',
  'blocked',
  'machine_name',
  'employee_backend',
  'employee_launch_model',
  'employee_launch_reasoning_effort',
  'stage',
  'ticket_status',
  'agent_state',
  'worker_error_reason',
  'worker_error_detail',
  'github_wait',
  'is_backlogged',
  'record_sha256',
  'deadline',
  'project_id',
  'starting_branch',
  'manager_id',
  'stage_reviewers',
  'ceiling',
  'ceiling_holder',
  'needs',
  'awaiting_answer',
];
/** The human header leads with the work summary; JSON keeps its raw fields. */
function ticket_headers(data: Body): [Body, Body] {
  const header = Object.fromEntries(
    TICKET_HEADER_KEYS.filter((key) => key in data).map((key) => [key, data[key]]),
  );
  if (data.worker_setup) header.setting_up = 'Setting up';
  const human: Body = {};
  if ('title' in data) human.title = data.title;
  human.recap = format_recap(data);
  if ('ticket_status' in data)
    human.ticket_status = ticket_status_label(data.ticket_status, data.ceiling_holder);
  if ('agent_state' in data) human.worker = data.agent_state;
  if ('stage' in data) human.stage = data.stage;
  if ('needs' in data) human.needs = need_display(data.needs, data.ceiling_holder);
  if (data.stage_reviewers)
    human.stage_reviewers = Object.fromEntries(
      Object.entries(data.stage_reviewers).map(([stage, p]) => [
        stage,
        p ? principal_text(p as Principal) : 'None',
      ]),
    );
  if ('ceiling' in data) human.ceiling = data.ceiling;
  if ('ceiling_holder' in data) human.ceiling_holder = principal_text(data.ceiling_holder);
  if (data.awaiting_answer && data.needs !== 'owner_answer') human.awaiting_answer = true;
  const blockers: Body[] = data.blocker_summary?.blocked_by ?? [];
  if (blockers.length)
    human.blocked_by = blockers
      .map((b) => `${scalar(b.title)} (${scalar(b.ticket_id)}, ${scalar(b.stage)})`)
      .join('; ');
  const hidden = ['awaiting_answer', 'needs', 'ceiling_holder', 'agent_state', 'is_backlogged'];
  for (const [key, value] of Object.entries(header))
    if (!(key in human) && !hidden.includes(key)) human[key] = value;
  return [header, human];
}
const filed_text = (data: Body, field: string) =>
  data.filed_texts && Object.hasOwn(data.filed_texts, field) ? data.filed_texts[field] : null;
/** The HTML that draws a card. The answer about a Ticket does not hold it, and the card does. */
async function card_design(inv: Invocation, data: Body, field: string): Promise<string | null> {
  if (!filed_text(data, field)) return null;
  const { card } = await send(
    inv,
    'GET',
    `/api/tickets/${quote(data.id)}/workspace/fields/${quote(field)}`,
  );
  const html = card?.design?.html;
  return html ? (await read_served_file(inv, html)).toString('utf8') : null;
}
/** The parts and the design of one proposal, with the HTML in place of its file name. */
async function read_card_file(inv: Invocation, ticket_id: string, file: string) {
  if (is_of_another(resolve(file), `tickets/${ticket_id}/`))
    fail_validation(
      inv,
      `${file} is in the folder of another agent. Make a card file of your own.`,
    );
  const from_file = { ...inv, values: { ...inv.values, input_json: file } };
  const card = await read_json_input(from_file, 'card file');
  await read_design_files(from_file, [card], ticket_id);
  return card;
}
const read_design = async (inv: Invocation, sha256: string) =>
  (await read_served_file(inv, design_address(sha256))).toString('utf8');
/** One part of a result, such as `price.model`, or `design.flats.2.photo` inside an item. */
async function filed_part(inv: Invocation, data: Body, name: string): Promise<string | null> {
  const [field, ...address] = name.split('.');
  if (address.join('.') === 'design.html') return card_design(inv, data, field!);
  const filed = filed_text(data, field!);
  if (!filed || !address.length) return null;
  const link = filed.html[address.join('.')];
  if (link) return (await read_served_file(inv, link)).toString('utf8');
  const { structure } = data.workflow.stages.find((s: Body) => s.gating_field === field);
  return filed_part_text(structure as ProposalStructure, filed.text, address);
}
async function ticket_parts(
  inv: Invocation,
  data: Body,
  names: readonly string[],
  worker_view: boolean,
): Promise<RecordParts> {
  const parts: RecordParts = new Map();
  for (const field of data.workflow.fields) {
    const settled = Object.hasOwn(data.field_values, field.id) ? data.field_values[field.id] : null;
    const filed = filed_text(data, field.id)?.text ?? null;
    parts.set(
      field.id,
      part(settled && (filed ?? settled), {
        // A text in parts that waits, or that a Send back returned.
        proposal: settled === null ? filed : null,
        approval: Object.hasOwn(data.field_approvals ?? {}, field.id)
          ? data.field_approvals[field.id]
          : undefined,
      }),
    );
  }
  const workflow = data.workflow;
  const guide = (text: string) => skill_text(workflow.specialist_skill, text, true);
  parts.set(
    'workflow',
    part(
      worker_view && workflow.stages
        ? {
            ...workflow,
            guidance: workflow.guidance && guide(workflow.guidance),
            stages: workflow.stages.map((stage: Parameters<typeof worker_stage>[0]) => ({
              ...worker_stage(stage),
              instructions: stage.instructions && guide(stage.instructions),
            })),
          }
        : workflow,
    ),
  );
  const waiting = data.pending_proposal ?? null;
  const filed = waiting && filed_text(data, waiting.field);
  parts.set('proposal', part(filed ? { ...waiting, body: filed.text } : waiting));
  parts.set('recap', part(data.recap ?? ''));
  for (const field of new Set(record_parts(inv, names) ?? [])) {
    if (parts.has(field) || field === 'rejection') continue;
    const one = await filed_part(inv, data, field);
    if (one !== null) {
      parts.set(field, part(one));
      continue;
    }
    const body = await send(
      inv,
      'GET',
      `/api/tickets/${quote(String(data.id))}/workspace/fields/${quote(field)}`,
    );
    parts.set(field, part(body.value));
  }
  return parts;
}
function decision_line(decision: Body | null, show: string): string {
  if (decision === null) return 'none yet';
  if (decision.decision === 'accepted_automatically')
    return `Regular Staff accepted the ${decision.field_label} without a review.`;
  // A decision from before Regular Staff kept them. Only the approval is known.
  if (decision.proposal_id === null)
    return `${decision.actor_label}: the ${decision.field_label}. Regular Staff has no record of a note.`;
  const verb = decision.decision === 'approve' ? 'approved' : 'sent back';
  return (
    `${decision.actor_label} ${verb} the ${decision.field_label} proposal #${scalar(decision.proposal_id)}, ` +
    (decision.delivery === null ? 'without a note.' : `with a note. Read it: ${show}`)
  );
}
async function show_ticket(inv: Invocation): Promise<CommandResult> {
  const positional = [inv.values.ticket_id, ...(inv.values.part_names ?? [])].filter(
    (word): word is string => word != null,
  );
  if (positional[0] === '-') positional.shift();
  const named = positional[0]?.startsWith('t_') ? positional.shift()! : null;
  if (inv.values.decision && positional.length)
    fail_validation(inv, '--decision cannot be combined with part names');
  const tid = named ?? ticket_id(inv, null);
  const reader = caller(inv);
  const own = !named && reader?.kind !== 'reviewer';
  const data = await send(
    inv,
    'GET',
    own ? `/api/tickets/${tid}/worker-self` : '/api/tickets',
    own ? {} : { params: { detail: 'full', id: tid } },
  );
  require_current_server(
    inv,
    has(data, 'needs') && (!inv.values.decision || has(data, 'decision')),
  );
  // One part prints as it is, so that an agent can keep it in a file and change it.
  if (positional.length === 1 && !inv.values.as_json) {
    const one = await filed_part(inv, data, positional[0]!);
    if (one !== null) return raw(one.endsWith('\n') ? one : one + '\n');
  }
  const [header, human] = ticket_headers(data);
  if (!inv.values.as_json) {
    const account = await account_name(inv, data.employee_account_id);
    if (account !== null) human.employee_account = account;
    for (const holder of [human, human.stage_reviewers ?? {}])
      for (const [key, value] of Object.entries(holder))
        if ((holder !== human || key === 'ceiling_holder') && typeof value === 'string')
          holder[key] = await with_account_names(inv, value);
  }
  if (has(data, 'decision'))
    human.decision = decision_line(
      data.decision,
      `${CLI_COMMAND} ticket show ${named ? `${named} ` : ''}--decision`,
    );
  if (inv.values.decision)
    return emit_record(
      inv,
      header,
      new Map([['decision', part(data.decision)]]),
      ['decision'],
      human,
    );
  const holder = data.ceiling_holder;
  const reviewing =
    data.pending_proposal &&
    ((reader?.kind === 'chief' && holder?.kind === 'chief') ||
      (reader?.kind === 'reviewer' && holder?.kind === 'agent' && reader.id === tid) ||
      (reader?.kind === 'manager' && holder?.kind === 'manager' && reader.id === holder.id));
  return emit_record(
    inv,
    header,
    await ticket_parts(inv, data, positional, own || reader?.kind === 'ticket'),
    positional,
    human,
    reviewing ? questions_for_review(data.workflow, data.stage, data) : [],
    data.workflow.stages?.find((s: Body) => approvalEndsTicket(data.workflow.stages, s.id))
      ?.gating_field,
  );
}
const starting_file_address = ({ values }: Invocation): string =>
  `/api/starting-files/${[values.file_set, ...values.path.split('/')].map((part) => quote(part)).join('/')}`;
async function find_starting_file(inv: Invocation): Promise<Body | undefined> {
  const { starting_files } = await send(inv, 'GET', '/api/starting-files');
  return starting_files.find(
    (file: Body) => file.file_set === inv.values.file_set && file.path === inv.values.path,
  );
}
/** skill edit and worker-type skill: a description, a body, or both. */
async function skill_patch(inv: Invocation): Promise<Body> {
  const patch: Body = {};
  if (inv.values.description != null) {
    if (!inv.values.description.trim()) fail_validation(inv, 'description must not be blank');
    patch.description = inv.values.description;
  }
  const body = await read_text(inv, {
    inline: 'message',
    label: 'skill body',
    optional: 'description' in patch,
  });
  if (body !== null) patch.markdown_body = body;
  return patch;
}
/**
 * Approve and send back are one decide command. Each run is a new operation, so a refused
 * decision can be corrected and sent again. The proposal id still stops a second decision.
 * Prints the Ticket, as the commands did before decide.
 */
async function decide(inv: Invocation, tid: string, command: Body): Promise<Body> {
  const operation_id = `cli:${randomUUID()}`;
  const data = await send(
    inv,
    'POST',
    `/api/tickets/${tid}/decision-operations/${encodeURIComponent(operation_id)}`,
    { json_body: command },
  );
  if (data.receipt?.outcome === 'refused')
    fail_validation(inv, scalar(data.receipt.error?.message ?? 'the decision was refused'), {
      detail: data.receipt.error?.detail ?? {},
    });
  return send(inv, 'GET', '/api/tickets', { params: { detail: 'full', id: tid } });
}
async function approve(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  if (v.note != null && !v.note.trim()) fail_validation(inv, '--note must not be blank');
  const tid: string = v.ticket_id;
  const detail = await send(inv, 'GET', '/api/tickets', { params: { detail: 'full', id: tid } });
  const stage = detail.stage;
  const field =
    detail.workflow.stages.find((candidate: Body) => candidate.id === stage)?.gating_field ?? null;
  if (field === null)
    fail_validation(inv, `ticket in ${scalar(stage)} has nothing to approve`, {
      no_route: `No ${CLI_COMMAND} approval call is available for this Ticket.`,
    });
  if (detail.pending_proposal === null || detail.pending_proposal.field !== field)
    fail_validation(inv, `no pending ${scalar(field)} proposal`, {
      no_route: `No ${CLI_COMMAND} approval call is available until a proposal exists.`,
    });
  const proposal_id = v.proposal_id ?? detail.pending_proposal.proposal_id;
  if (scalar(proposal_id) !== scalar(detail.pending_proposal.proposal_id))
    fail_validation(inv, 'the visible proposal changed; read it again before approving');
  const final_approval = detail.workflow.advance?.[stage] === 'done';
  if (v.ceiling == null && v.holder != null) fail_validation(inv, '--holder requires --ceiling');
  if (v.kickoff_title != null && !is_brief_field(field))
    fail_validation(inv, '--kickoff-title only applies while approving the brief');
  // With no --holder, the server keeps the Reviewer.
  const next_holder =
    final_approval || v.holder == null
      ? undefined
      : await approval_holder(inv, v.holder, detail.machine_id ?? null);
  const ticket = await decide(inv, tid, {
    decision: 'approve',
    field,
    proposal_id,
    ...(v.note != null ? { message: v.note } : {}),
    ...(v.kickoff_title != null ? { kickoff_title: v.kickoff_title } : {}),
    ...(!final_approval && v.ceiling != null
      ? drop_none({
          next_ceiling: v.ceiling,
          next_holder,
          expected_stage_reviewers: detail.stage_reviewers,
        })
      : {}),
  });
  const supervisor = caller(inv);
  const own_note =
    final_approval &&
    v.note != null &&
    supervisor?.kind === detail.manager?.kind &&
    (supervisor?.kind === 'chief' || supervisor?.id === detail.manager?.id);
  return emit(
    ticket,
    v.as_json,
    `${scalar(tid)} approved ${scalar(field)}` +
      (own_note
        ? `. The Ticket is Done. No agent receives your note. It stays in the Ticket: ${CLI_COMMAND} ticket show ${scalar(tid)} --decision`
        : ''),
  );
}
async function send_back(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const tid: string = v.ticket_id;
  const guidance = await read_text(inv, { inline: 'message', label: 'guidance' });
  const detail = await send(inv, 'GET', '/api/tickets', { params: { detail: 'full', id: tid } });
  if (!detail.pending_proposal) fail_validation(inv, 'no pending proposal to send back');
  const ticket = await decide(inv, tid, {
    decision: 'send_back',
    field: detail.pending_proposal.field,
    proposal_id: v.proposal_id ?? detail.pending_proposal.proposal_id,
    message: guidance,
  });
  return emit(ticket, v.as_json, `${scalar(tid)} proposal sent back`);
}
/** The proposal stays as it is and waits for the new Reviewer. */
async function move_review(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const tid: string = v.ticket_id;
  const note = await read_text(inv, { inline: 'message', label: 'message', optional: true });
  const detail = await send(inv, 'GET', '/api/tickets', { params: { detail: 'full', id: tid } });
  if (!detail.pending_proposal) fail_validation(inv, 'no proposal waits for a review');
  const reviewer = await approval_holder(inv, v.to, detail.machine_id ?? null);
  const ticket = await send(inv, 'PATCH', `/api/tickets/${tid}`, {
    json_body: {
      stage_reviewers: { [detail.stage]: reviewer },
      expected_stage_reviewers: detail.stage_reviewers,
      ...(note === null ? {} : { review_note: note }),
    },
  });
  const moved_to = await with_account_names(inv, principal_text(reviewer));
  return emit(ticket, v.as_json, `${scalar(tid)} review moved to ${moved_to}`);
}
const SCOPE_NOUNS: Record<string, [string, string]> = {
  live: ['live Ticket', 'live Tickets'],
  backlog: ['Ticket in backlog', 'Tickets in backlog'],
  done: ['done Ticket', 'done Tickets'],
  all: ['Ticket', 'Tickets'],
};
async function list_tickets(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const scopes = (['backlog', 'done', 'all'] as const).filter((scope) => v[scope]);
  if (scopes.length > 1) fail_validation(inv, 'use only one of --backlog, --done, or --all');
  if (v.manager != null && v.chief) fail_validation(inv, 'use only one of --manager or --chief');
  const scope = scopes[0] ?? 'live';
  const data = await send(inv, 'GET', '/api/tickets', {
    params: drop_none({
      detail: 'summary',
      scope,
      machine_id: v.machine_id,
      unblocked: v.unblocked || null,
      needs: v.needs?.length ? v.needs : null,
      manager_id: v.manager,
      manager_kind: v.chief ? 'chief' : null,
      worker_type: v.worker_type?.length ? v.worker_type : null,
      stage: v.stage?.length ? v.stage : null,
      exclude_stage: v.exclude_stage?.length ? v.exclude_stage : null,
      search: v.search,
      project: v.project,
      project_id: v.project_id,
      limit: v.limit,
      offset: v.offset,
    }),
  });
  require_current_server(
    inv,
    Array.isArray(data.tickets) &&
      data.tickets.every((row: Body) => has(row, 'needs')) &&
      (scopes.length > 0 || has(data.page, 'not_shown')),
  );
  if (v.as_json) return emit(data, true, '');
  const tickets: Body[] = data.tickets;
  const page: Body = data.page;
  const output: string[] = [];
  if (tickets.length) {
    for (const ticket of tickets) {
      output.push(
        scalar(ticket.title),
        `  ${format_recap(ticket)}`,
        `  ticket_status: ${ticket_status_label(ticket.ticket_status, ticket.ceiling_holder)} | Worker: ${scalar(ticket.agent_state)}`,
        `  machine_id: ${scalar(ticket.machine_id)} | blocked: ${scalar(ticket.blocked)}`,
        `  stage: ${scalar(ticket.stage)} | needs: ${need_display(ticket.needs, ticket.ceiling_holder)}`,
        `  id: ${scalar(ticket.id)}` +
          (ticket.project ? ` | project: ${scalar(ticket.project)}` : ''),
      );
      if (ticket.worker_setup) output.push('  setting up');
    }
  } else if (numeric_value(page.match_count)) output.push('No results at this offset.');
  output.push(`${plural(page.match_count, ...SCOPE_NOUNS[scope])}.`);
  const backlog = numeric_value(page.not_shown?.backlog) ?? 0;
  const done = numeric_value(page.not_shown?.done) ?? 0;
  if (backlog || done)
    output.push(`Not shown: ${backlog} in backlog, ${done} done. Add --backlog, --done, or --all.`);
  if (!page.complete) output.push(...paging_lines(page));
  return raw(output.join('\n') + '\n');
}
async function list_managers(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  if ([v.settled, v.all, v.archived].filter(Boolean).length > 1)
    fail_validation(inv, 'use only one of --settled, --all, or --archived');
  const data = await send(inv, 'GET', '/api/managers', {
    params: drop_none({
      detail: 'summary',
      settled: v.all || v.archived ? null : !!v.settled,
      archived: v.archived ? true : null,
      search: v.search,
      project: v.project,
      project_id: v.project_id,
      limit: v.limit,
      offset: v.offset,
    }),
  });
  require_current_server(
    inv,
    Array.isArray(data.managers) &&
      data.managers.every((row: Body) => has(row, 'ticket_needs')) &&
      (v.settled || v.all || v.archived || has(data.page, 'not_shown')),
  );
  if (v.as_json) return emit(data, true, '');
  const managers: Body[] = data.managers;
  const page: Body = data.page;
  const output: string[] = [];
  if (managers.length) {
    const table = columns(
      managers.map((row) => [
        scalar(row.id),
        scalar(row.title) +
          (row.archived_at != null ? ' | archived' : row.settled ? ' | settled' : ''),
        need_counts_display(row.ticket_needs),
      ]),
    );
    managers.forEach((row, index) => output.push(table[index], `  ${format_recap(row)}`));
  } else
    output.push(numeric_value(page.match_count) ? 'No results at this offset.' : 'No matches.');
  const settled = numeric_value(page.not_shown?.settled) ?? 0;
  if (settled) output.push(`Not shown: ${settled} settled. Add --settled or --all.`);
  const archived = numeric_value(page.not_shown?.archived) ?? 0;
  if (archived) output.push(`Not shown: ${archived} archived. Add --archived.`);
  if (!page.complete) output.push(...paging_lines(page));
  return raw(output.join('\n') + '\n');
}
const MANAGER_PARTS = ['recap'];
async function manager_show(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const positional = [v.manager_id, ...(v.part_names ?? [])].filter(
    (word): word is string => word != null,
  );
  // The parts are a closed set, so a first word that is a part name is not a Manager id.
  const first_part = positional[0]?.split(',')[0];
  const named = positional.length && ![...MANAGER_PARTS, 'page'].includes(first_part!);
  const own = caller(inv);
  const id: string | undefined = named
    ? positional.shift()
    : own?.kind === 'manager'
      ? own.id
      : undefined;
  if (id === undefined)
    return fail_validation(inv, 'manager id required: pass it or run as a Manager');
  const requested = record_parts(inv, positional);
  if (requested?.includes('page'))
    fail_validation(inv, 'page is not a part of manager show', {
      recovery: `${CLI_COMMAND} page show --manager MANAGER_ID`,
    });
  const data = await send(inv, 'GET', '/api/managers', { params: { detail: 'full', id } });
  require_current_server(inv, has(data, 'ticket_needs'));
  const header: Body = {};
  for (const key of ['id', 'title', 'project_id', 'project'])
    if (key in data) header[key] = data[key];
  header.settled = data.settled;
  if (data.archived_at != null) header.archived_at = data.archived_at;
  for (const key of ['page_revision', 'page_character_count'])
    if (key in data) header[key] = data[key];
  if (data.manager != null)
    Object.assign(header, {
      manager_agent_key: data.manager.agent_key,
      manager_conversation_id: data.manager.conversation_id,
      employee_backend: data.manager.launch_configuration.employee_backend,
      employee_launch_model: data.manager.launch_configuration.employee_launch_model,
      employee_launch_reasoning_effort:
        data.manager.launch_configuration.employee_launch_reasoning_effort,
    });
  const account_id = data.manager?.launch_configuration.employee_account_id;
  if (account_id != null) {
    if (inv.values.as_json) header.employee_account_id = account_id;
    else {
      const account = await account_name(inv, account_id);
      if (account !== null) header.employee_account = account;
    }
  }
  Object.assign(header, {
    page_read: `${CLI_COMMAND} page show --manager ${id}`,
    page_edit: `${CLI_COMMAND} page edit --manager ${id}`,
  });
  header.tickets = need_counts_display(response_field(inv, data, 'ticket_needs'));
  const parts: RecordParts = new Map([['recap', part(data.recap)]]);
  return emit_record(inv, header, parts, positional);
}
async function review(inv: Invocation): Promise<CommandResult> {
  const data = await send(inv, 'GET', '/api/review');
  require_current_server(inv, has(data, 'skipped') && has(data, 'cards'));
  if (!data.available) {
    const message = 'Review is not available right now.';
    throw new CliFailure({
      exit_code: 1,
      stdout: '',
      stderr: inv.values.as_json
        ? json({ error: { code: 'review_unavailable', message, detail: {} } }) + '\n'
        : message + '\n',
    });
  }
  if (inv.values.as_json) return emit(data, true, '');
  const cards: Body[] = data.cards;
  const { working_text, claims } = data;
  if (!cards.length && !working_text && !claims) return raw('Nothing waits on the User.\n');
  const label = (card: Body) =>
    card.kind === 'chief'
      ? CHIEF_LABEL
      : `${card.kind === 'manager' ? 'Manager' : 'Ticket'} ${JSON.stringify(scalar(card.title))}`;
  const rows = cards.map((card) => [
    label(card),
    (card.skipped ? 'skipped' : 'new') + (card.placed ? ', placed' : ''),
    (card.waits as string[]).join(', '),
    card.waiting_since == null ? '-' : age_text(card.waiting_since),
  ]);
  if (working_text)
    rows.push([
      'Text on how to work with the User',
      working_text.skipped ? 'skipped' : 'new',
      'first text',
      age_text(working_text.waiting_since),
    ]);
  if (claims)
    rows.push([
      'Claims',
      claims.skipped ? 'skipped' : 'new',
      `${scalar(claims.claims)} to judge`,
      age_text(claims.waiting_since),
    ]);
  const table = columns(rows.map((row, index) => [String(index + 1), ...row]));
  const head = `${rows.length === 1 ? '1 card waits' : `${rows.length} cards wait`} on the User, ${cards.some((card) => card.placed) ? 'placed cards first, then ' : ''}oldest first: ${review_counts(data)}.`;
  return raw([head, ...table].join('\n') + '\n');
}
function review_counts(data: Body): string {
  const cards: Body[] = [...data.cards, data.working_text, data.claims].filter(Boolean);
  const skipped = cards.filter((card) => card.skipped).length;
  return `${cards.length - skipped} new, ${skipped} skipped`;
}
async function move_review_cards(inv: Invocation): Promise<CommandResult> {
  const { to, ticket_ids, manager_ids, chief, as_json } = inv.values;
  const cards = [
    ...ticket_ids.map((id: string) => ({ kind: 'ticket', id })),
    ...manager_ids.map((id: string) => ({ kind: 'manager', id })),
    ...(chief ? [{ kind: 'chief', id: 'chief' }] : []),
  ];
  if (!cards.length)
    return fail_validation(inv, 'Name at least one card with --ticket, --manager or --chief.');
  const data = await send(inv, 'POST', '/api/review-skips/move-cards', {
    json_body: { to, cards },
  });
  return emit(data, as_json, `Moved to ${to}. Review now holds ${review_counts(data)}.`);
}
async function order_review_cards(inv: Invocation): Promise<CommandResult> {
  const { cards, oldest_first, as_json } = inv.values;
  if (Boolean(cards.length) === oldest_first)
    return fail_validation(inv, 'Name at least one card, or use --oldest-first alone.');
  const data = await send(inv, 'POST', '/api/review-skips/order-cards', { json_body: { cards } });
  return emit(
    data,
    as_json,
    oldest_first
      ? 'Review is oldest first again.'
      : `Order saved. Run ${CLI_COMMAND} review to see it.`,
  );
}
async function recap(inv: Invocation): Promise<CommandResult> {
  const self = caller(inv);
  if (self === null)
    return fail_validation(inv, 'recap needs an agent identity (REGULAR_STAFF_ACTOR and its id)', {
      no_route: `No ${CLI_COMMAND} call writes a recap without an agent identity.`,
    });
  const text = await read_text(inv, { inline: 'message', label: 'recap' });
  const json_body = { recap: text };
  const id = self.kind === 'chief' ? 'chief' : self.id;
  const data = await send(
    inv,
    'PATCH',
    `/api/${self.kind === 'ticket' ? 'tickets' : 'managers'}/${quote(id)}`,
    { json_body },
  );
  return emit(data, inv.values.as_json, 'recap written');
}
/** One message as text: who sent it and what it says. */
function message_text(payload: Body): string {
  if (typeof payload.text === 'string') return payload.text;
  return ((payload.content ?? []) as Body[])
    .map((piece) =>
      piece.piece === 'text' ? String(piece.text) : `[${String(piece.file_name ?? piece.piece)}]`,
    )
    .join('\n');
}
function history_note(kind: HistoryMessageRows[string], payload: Body): string {
  switch (kind) {
    case 'prompt_refused':
      return ` [Not delivered · ${payload.refusal_detail ?? payload.refusal_reason.replaceAll('_', ' ')}]`;
    case 'prompt_uncertain':
      return ' [Delivery unconfirmed]';
    case 'prompt_discarded':
      return ' [Not delivered · no longer applicable]';
    case 'prompt':
    case 'agent_message':
      return '';
  }
}
function history_text(
  tid: string,
  events: Body[],
  rows: HistoryMessageRows,
  has_more: boolean,
  after: unknown,
): string {
  const ordered = [...events].sort(
    (a, b) => (numeric_value(a.sequence) ?? 0) - (numeric_value(b.sequence) ?? 0),
  );
  const output: string[] = [];
  for (const event of ordered) {
    const sequence = scalar(event.sequence);
    const kind = rows[sequence];
    if (!kind) continue;
    const time = new Date((numeric_value(event.created_at) ?? 0) * 1000)
      .toISOString()
      .slice(0, 16)
      .replace('T', ' ');
    const sender =
      event.kind === 'agent_message'
        ? 'Worker'
        : senderName(scalar(event.payload.sender_label ?? 'unknown'));
    const body = message_text(event.payload).replace(/\n/g, '\n  ');
    const note = history_note(kind, event.payload);
    output.push(`#${sequence} ${time} ${sender}${note}: ${body}`);
  }
  const others = ordered.length - output.length;
  if (!output.length) output.push(`${tid} has no messages on this page.`);
  if (others) output.push(`plus ${others} other events; use --json`);
  if (has_more && ordered.length)
    output.push(
      after != null
        ? `More follow. Use --after ${scalar(ordered.at(-1)!.sequence)}.`
        : `More came before. Use --before ${scalar(ordered[0].sequence)}.`,
    );
  return output.join('\n');
}
async function ticket_schema(inv: Invocation): Promise<CommandResult> {
  const { ticket_schema_document, ticket_schema_text } = await import('./ticket_schema.ts');
  const operations = inv.values.operation ? [inv.values.operation] : ['create', 'edit'];
  const document = ticket_schema_document(operations);
  return emit(document, inv.values.as_json, ticket_schema_text(document));
}

export async function run_work_command(inv: Invocation): Promise<CommandResult> {
  const path = inv.command.path.join(' ');
  const v = inv.values;
  const as_json = v.as_json;
  let data: Body;
  switch (path) {
    case 'simulator handoff':
    case 'simulator clone':
      if (!executor_client_settings(inv.environment).root)
        fail_validation(inv, 'Run this command as a Mac Ticket Worker.');
      data = await executor_request(
        inv,
        'write',
        path === 'simulator handoff'
          ? { operation: 'simulator.handoff', arguments: { udid: v.udid } }
          : { operation: 'simulator.clone', arguments: { source: v.source } },
      );
      return emit(data, as_json, data.udid);
    case 'message preview': {
      const { preview_message } = await import('./message_preview.ts');
      const result = await preview_message(inv, await read_named_file(inv, v.path));
      return emit(
        result,
        as_json,
        result
          .map((view) => [view.file, view.pressed, view.answer].filter(Boolean).join('\n'))
          .join('\n'),
      );
    }
    case 'message status':
      data = await send(inv, 'GET', `/api/messages/${quote(v.message_id)}/status`);
      return emit(
        data,
        as_json,
        message_status_text(
          data,
          message_outcomes[data.outcome as MessageStatusOutcome],
          data.message_id,
        ),
      );
    case 'subagent start': {
      const account_id = await account_id_for(
        inv,
        v.backend,
        v.account,
        v.account == null ? null : (await send(inv, 'GET', '/api/subagents')).machine_id,
      );
      data = await send(inv, 'POST', '/api/subagents', {
        json_body: {
          program: v.backend,
          model: v.model ?? null,
          reasoning_effort: v.reasoning_effort ?? null,
          account_id,
          title: v.title,
          task: await read_text(inv, { inline: 'message', label: 'task' }),
        },
      });
      return emit(
        data,
        as_json,
        `${data.name} works now as ${data.subagent_id}. You get its report as a message, so you can go on or end your turn.`,
      );
    }
    case 'subagent message':
      data = await send(inv, 'POST', `/api/subagents/${quote(v.subagent_id)}/message`, {
        json_body: { text: await read_text(inv, { inline: 'message', label: 'message' }) },
      });
      return emit(data, as_json, 'Your message is on its way. You get its report as a message.');
    case 'subagent stop':
      data = await send(inv, 'POST', `/api/subagents/${quote(v.subagent_id)}/stop`);
      return emit(data, as_json, `${data.subagent_id} stopped. A new message lets it go on.`);
    case 'subagent list':
      data = await send(inv, 'GET', '/api/subagents');
      return emit(
        data,
        as_json,
        data.subagents.length
          ? data.subagents
              .map(
                (one: Body) =>
                  `${one.subagent_id} · ${scalar(one.name)} · ${one.works ? 'works' : 'does not work now'}`,
              )
              .concat(
                data.older_left_out
                  ? `${data.older_left_out} older ones are left out. You can still use the ID of each one.`
                  : [],
              )
              .join('\n')
          : 'You have no sub-agent of Regular Staff.',
      );
    case 'wait-for-checks':
      data = await send(inv, 'POST', '/api/github/check-waits', { json_body: { url: v.url } });
      return emit(
        data,
        as_json,
        data.result === null
          ? 'The wait started. You get a message when there is a result, so you can end your turn. A new push needs no new wait.'
          : `There is a result already, so no wait started. ${data.result}`,
      );
    case 'send-message': {
      const selected =
        Number(!!v.owner) +
        Number(!!v.chief) +
        Number(v.ticket_id != null) +
        Number(v.manager_id != null);
      if (selected !== 1)
        fail_validation(
          inv,
          'send-message requires exactly one of --owner, --chief, --ticket, or --manager',
        );
      if (v.urgent && !v.owner) fail_validation(inv, '--urgent works only with --owner');
      const text = await read_text(inv, { inline: 'message', label: 'message' });
      const target = v.owner
        ? { kind: 'owner', id: 'owner' }
        : v.chief
          ? { kind: 'chief', id: 'chief' }
          : v.ticket_id != null
            ? { kind: 'ticket', id: v.ticket_id }
            : { kind: 'manager', id: v.manager_id };
      // One ID names the message: the machine's request ID, or the body's message_id over HTTP.
      const message_id = kept_write_id(inv) ?? randomUUID();
      const { message, paths } =
        v.owner && text
          ? comparison_files(inv, text, v.files ?? [])
          : { message: text, paths: v.files ?? [] };
      const attachment_upload_ids = await upload_message_files(inv, target, message_id, paths);
      data = await send(inv, 'POST', '/api/messages/send', {
        json_body: {
          target,
          message,
          mode: v.mode,
          ...(v.urgent ? { urgent: true } : {}),
          ...(attachment_upload_ids.length ? { attachment_upload_ids } : {}),
          ...(executor_client_settings(inv.environment).root ? {} : { message_id }),
        },
        request_id: message_id,
      });
      return emit(
        { ...data, message_id },
        as_json,
        data.fate === 'accepted'
          ? message_status_text(data, 'accepted for delivery', message_id)
          : data.fate === 'recorded'
            ? `recorded · ${message_id}`
            : `message ${scalar(data.fate)}` +
              (data.fate === 'refused' ? `: ${scalar(data.refusal_reason)}` : ''),
      );
    }
    case 'recap':
      return recap(inv);
    case 'agent list': {
      const result: WorkingAgents = await send(inv, 'GET', '/api/navigation/view/working-agents');
      return emit(
        result,
        as_json,
        [
          `${scalar(result.running_conversations)} staff working`,
          ...result.agents.flatMap((agent) => [
            [
              ...(agent.kind === 'chief'
                ? [CHIEF_LABEL]
                : [
                    agent.kind === 'ticket'
                      ? 'Worker'
                      : agent.kind === 'manager'
                        ? 'Manager'
                        : agent.kind === 'reviewer'
                          ? 'Reviewer'
                          : agent.kind === 'subagent'
                            ? 'Sub-agent'
                            : 'unknown',
                    agent.title ?? agent.id ?? 'unknown',
                  ]),
              agent.machine_name ?? agent.machine_id ?? 'unknown',
              agent.activity ?? 'unknown',
              `background tasks: ${scalar(agent.background_task_count)}`,
              ...(agent.reason ? [`${agent.reason} (${agent.conversation_id})`] : []),
            ].join(' · '),
            ...agent.background_tasks.map((task) => {
              const age =
                task.started_at === null ? 'age unknown' : `age ${age_text(task.started_at)}`;
              return `  ${capped_failure_text(task.task_description, 120)} · ${age} · time without progress unknown`;
            }),
          ]),
        ].join('\n'),
      );
    }
    case 'review':
      return review(inv);
    case 'move-review-cards':
      return move_review_cards(inv);
    case 'order-review-cards':
      return order_review_cards(inv);
    case 'worker-type list':
      data = await send(inv, 'GET', '/api/worker-types?supported=true');
      return emit(
        data,
        as_json,
        lines(data.worker_types, (item) => scalar(item.worker_type)),
      );
    case 'worker-type show':
      data = await send(inv, 'GET', `/api/worker-types/${v.worker_type}`);
      if (v.out != null) {
        const files = await write_design_files(
          data,
          v.out,
          (sha256) => read_design(inv, sha256),
          (message) => fail_validation(inv, message),
        );
        return emit({ files }, as_json, files.join('\n'));
      }
      return emit(data, as_json, json(data, { indent: 2, ensure_ascii: false }));
    case 'worker-type save': {
      const record = await read_json_input(inv, 'Worker type record');
      await read_design_files(inv, record.stages);
      // The machine is known only when a Ticket uses this type.
      await use_reviewer_account_ids(inv, record, () => null);
      data = await send(inv, 'POST', '/api/worker-types', { json_body: record });
      return emit(data, as_json, `${scalar(data.worker_type)} saved`);
    }
    case 'worker-type delete':
      data = await send(inv, 'DELETE', `/api/worker-types/${quote(v.worker_type)}`);
      return emit(data, as_json, `${scalar(v.worker_type)} deleted`);
    case 'worker-type skill': {
      const patch = await skill_patch(inv);
      const worker_path = quote(v.worker_type);
      const definition = await send(inv, 'GET', `/api/worker-types/${worker_path}`);
      const name = definition.profile.specialist_skill;
      data = await send(inv, 'PATCH', `/api/skills/${quote(name)}`, { json_body: patch });
      if (as_json) data = (await send(inv, 'GET', `/api/workers/${worker_path}`)).settings;
      return emit(data, as_json, `${scalar(name)} saved`);
    }
    case 'skill list':
      data = await send(inv, 'GET', '/api/skills');
      return emit(
        data,
        as_json,
        lines(data.skills, (item) => scalar(item.name)),
      );
    case 'skill show':
      data = await send(inv, 'GET', `/api/skills/${quote(v.name)}`);
      return as_json ? emit(data, true, '') : raw(data.markdown_body);
    case 'skill edit':
      data = await send(inv, 'PATCH', `/api/skills/${quote(v.name)}`, {
        json_body: await skill_patch(inv),
      });
      return emit(data, as_json, `${scalar(data.name)} saved`);
    case 'skill apply': {
      const manifest = await read_json_input(inv, 'skill manifest');
      data = await send(inv, 'POST', '/api/skills/apply', { json_body: manifest });
      return emit(data, as_json, `applied ${scalar(data.skills.length)} skills`);
    }
    case 'skill delete':
      data = await send(inv, 'DELETE', `/api/skills/${quote(v.name)}`);
      return emit(data, as_json, `${scalar(data.name)} deleted`);
    case 'skill write-file': {
      const content = await read_text(inv, { inline: 'message', label: 'file text' });
      data = await send(inv, 'PUT', `/api/skills/${quote(v.name)}/files`, {
        json_body: { path: v.path, content },
      });
      return emit(data, as_json, `${scalar(data.name)}/${scalar(data.path)} written`);
    }
    case 'skill check': {
      data = await send(inv, 'GET', '/api/skills/stale');
      const refs = data.stale_references;
      const human = !refs.length
        ? 'every skill row names only things this build has'
        : refs
            .map(
              (item: Body) =>
                `${scalar(item.skill_name)}: ${scalar(item.kind)} ${scalar(item.reference)}`,
            )
            .join('\n') +
          `\n\n${scalar(data.skill_names.length)} skills hold something this build does not have`;
      return emit(data, as_json, human);
    }
    case 'starting-file list':
      data = await send(inv, 'GET', '/api/starting-files');
      return emit(
        data,
        as_json,
        lines(data.starting_files, (file) =>
          [file.file_set, file.path, file.read_when].filter(Boolean).map(scalar).join('  '),
        ),
      );
    case 'starting-file show': {
      const file = await find_starting_file(inv);
      if (!file) return fail_validation(inv, `${v.file_set} has no file ${v.path}`);
      return as_json ? emit(file, true, '') : raw(file.text);
    }
    case 'starting-file save': {
      const file: Body = {
        ...(v.read_when == null ? {} : { read_when: v.read_when }),
        text: await read_text(inv, { inline: 'message', label: 'file text' }),
      };
      data = (await find_starting_file(inv))
        ? await send(inv, 'PATCH', starting_file_address(inv), { json_body: file })
        : await send(inv, 'POST', '/api/starting-files', {
            json_body: { file_set: v.file_set, path: v.path, ...file },
          });
      return emit(data, as_json, `${scalar(data.path)} saved`);
    }
    case 'starting-file rename':
      data = await send(inv, 'PATCH', starting_file_address(inv), {
        json_body: { path: v.new_path },
      });
      return emit(data, as_json, `${scalar(v.path)} is now ${scalar(data.path)}`);
    case 'starting-file delete':
      data = await send(inv, 'DELETE', starting_file_address(inv));
      return emit(data, as_json, `${scalar(data.path)} deleted`);
    case 'project repositories': {
      data = await send(inv, 'GET', '/api/github/repositories');
      const words = String(v.search ?? '')
        .toLowerCase()
        .split(/\s+/);
      const repositories = data.repositories.filter(({ full_name }: Body) =>
        words.every((word) => full_name.toLowerCase().includes(word)),
      );
      return emit(
        { repositories, not_listed: data.not_listed },
        as_json,
        [
          lines(repositories, (row) =>
            [
              row.full_name,
              row.default_branch,
              `account ${scalar(row.account)}`,
              row.project_id ?? 'not in a Project',
            ].join('\t'),
          ),
          ...data.not_listed.map((reason: string) => `Not listed. ${reason}`),
        ].join('\n'),
      );
    }
    case 'project list':
      data = await send(inv, 'GET', '/api/projects', {
        params: { detail: 'summary', limit: v.limit, offset: v.offset },
      });
      return emit(
        data,
        as_json,
        paged(
          lines(data.projects, (row) =>
            [scalar(row.id), scalar(row.name), ...(row.repository_urls ?? [])].join(' '),
          ),
          data.page,
        ),
      );
    case 'project show': {
      data = await send(inv, 'GET', '/api/projects', {
        params: { detail: 'full', id: v.project_id },
      });
      const header = Object.fromEntries(
        ['id', 'name', 'folder_path', 'repository_url', 'default_branch']
          .filter((key) => key in data)
          .map((key) => [key, data[key]]),
      );
      header.repositories = data.repositories.map((item: Body) =>
        Object.fromEntries(
          ['name', 'repository_url', 'default_branch', 'ticket_use'].map((key) => [key, item[key]]),
        ),
      );
      return emit_record(inv, header, new Map([['summary', part(data.summary)]]), v.part_names);
    }
    case 'project repository add':
    case 'project repository set':
    case 'project repository remove': {
      const address = `/api/projects/${v.project_id}/repositories`;
      const json_body = drop_none({
        repository_url: v.repository_url,
        default_branch: v.default_branch,
        ticket_use: v.use?.replace('-', '_'),
      });
      if (path === 'project repository add') data = await send(inv, 'POST', address, { json_body });
      else {
        const project = await send(inv, 'GET', '/api/projects', {
          params: { detail: 'full', id: v.project_id },
        });
        const found = project.repositories.find((item: Body) => item.name === v.repository);
        if (!found) fail_validation(inv, `The project has no repository ${v.repository}.`);
        data =
          path === 'project repository set'
            ? await send(inv, 'PATCH', `${address}/${found.id}`, { json_body })
            : await send(inv, 'DELETE', `${address}/${found.id}`);
      }
      return emit(
        data,
        as_json,
        lines(data.repositories, (row) => `${scalar(row.name)} ${scalar(row.ticket_use)}`),
      );
    }
    case 'project create':
      data = await send(inv, 'POST', '/api/projects', {
        json_body: drop_none({
          name: v.name,
          summary: v.summary,
          folder_path: v.folder_path,
          repository_url: v.repository_url,
          default_branch: v.default_branch,
        }),
      });
      return emit(data, as_json, `${scalar(data.id)} ${scalar(data.name)}`);
    case 'project set': {
      const value = await read_text(inv, {
        inline: 'value',
        label: `${v.field} value`,
        clearable: true,
      });
      if (v.field === 'name' && value === null)
        fail_validation(inv, `${scalar(v.field)} cannot be cleared`);
      const field =
        v.field === 'folder-path'
          ? 'folder_path'
          : v.field === 'repository-url'
            ? 'repository_url'
            : v.field === 'default-branch'
              ? 'default_branch'
              : v.field;
      const next = v.field === 'summary' ? (value ?? '') : value;
      data = await send(inv, 'PATCH', `/api/projects/${v.project_id}`, {
        json_body: { [field]: next },
      });
      return emit(data, as_json, `${scalar(data.id)} ${scalar(v.field)} set`);
    }
    case 'machine models': {
      data = await send(inv, 'GET', '/api/conversation/backends', {
        params: { machine_id: v.machine_id, refresh: 'true' },
      });
      const models = data.backends.flatMap((card: Body) =>
        card.installed && card.identity?.status !== 'unauthenticated'
          ? card.available_models
              .filter((m: Body) => m.enabled !== false)
              .map((m: Body) => ({
                backend: card.backend_key,
                model: m.model_id,
                name: m.display_name,
                resolved_model: m.resolved_model_id,
                efforts: m.reasoning_effort_options,
              }))
          : [],
      );
      return emit(
        { models },
        as_json,
        lines(models, (row) => row.backend + '  ' + row.name + '  ' + row.model),
      );
    }
    case 'machine list':
      data = await send(inv, 'GET', '/api/machines');
      const { destination: cloud } = await send(inv, 'GET', '/api/cloud-computers/destination');
      return emit(
        cloud ? { ...data, cloud } : data,
        as_json,
        [
          ...data.machines.map(
            (entry: Body) =>
              `${scalar(entry.machine_id)} ${scalar(entry.name)} ${entry.available ? 'Available' : 'Away'}`,
          ),
          ...(cloud
            ? [
                `${scalar(cloud.machine_id)} ${scalar(cloud.name)} ${cloud.ready ? 'Ready' : 'Needs a setup by a person'}`,
              ]
            : []),
        ].join('\n'),
      );
    case 'machine move-work':
    case 'machine follow-move':
      return follow_move(inv);
    case 'machine register':
      data = await send(inv, 'POST', '/api/machines', { json_body: { name: v.name } });
      return emit(
        data,
        as_json,
        `Machine ${scalar(data.machine_id)} registered. Its credential, shown once: ${scalar(data.credential)}`,
      );
    case 'machine join-command': {
      const { validate_server_address } = await import('../server_link/logic.ts');
      let home_url: string;
      try {
        home_url = validate_server_address(v.home_url);
      } catch (error) {
        return fail_validation(inv, error instanceof Error ? error.message : 'Invalid home origin');
      }
      const metadata = await send(inv, 'GET', '/api/meta');
      let revision: string;
      try {
        revision = require_released_revision(metadata.app_sha);
      } catch (error) {
        return fail_validation(inv, (error as Error).message);
      }
      if (v.server_machine === (v.name != null))
        return fail_validation(inv, 'Give a machine name or --server-machine, not both');
      let grant;
      if (v.server_machine) {
        const { machines } = await send(inv, 'GET', '/api/machines');
        const home = machines.find((machine: { is_home: boolean }) => machine.is_home);
        grant = await send(inv, 'POST', `/api/machines/${quote(home.machine_id)}/credential`);
      } else grant = await send(inv, 'POST', '/api/machines', { json_body: { name: v.name } });
      const credential = grant.credential;
      let command: string;
      try {
        command = join_command(home_url, revision, String(grant.machine_id), credential);
      } catch (error) {
        return fail_validation(inv, (error as Error).message);
      }
      return raw(
        [
          "Use this same home's trusted HTTPS origin, or its local executor link socket on the home's own account. Check the address before you share the credential.",
          'On the new machine, use an authenticated GitHub CLI and run:',
          command,
          'At the private credential prompt, paste this value:',
          credential,
          'Keep this value private. Credential replacement revokes it.',
          'After the command, remove its temporary script: rm -- "$regular_staff_join_script"',
          '',
        ].join('\n'),
      );
    }
    case 'machine replace-credential':
      data = await send(inv, 'POST', `/api/machines/${quote(v.machine_id)}/credential`);
      return emit(
        data,
        as_json,
        `Machine ${scalar(data.machine_id)} has a new credential, shown once: ${scalar(data.credential)}`,
      );
    case 'ticket create': {
      const body = await read_json_input(inv, 'Ticket create input');
      if (v.machine_id != null) {
        if ('machine_id' in body) fail_validation(inv, 'machine_id accepts one input source');
        body.machine_id = v.machine_id;
      }
      await read_design_files(inv, body.workflow?.stages);
      await use_ticket_account_ids(inv, body);
      data = await send(inv, 'POST', '/api/tickets', { json_body: body });
      return emit(
        data,
        as_json,
        `${scalar(data.id)} ${scalar(data.stage)}\n${scalar(data.supervision_receipt)}`,
      );
    }
    case 'ticket schema':
      return ticket_schema(inv);
    case 'ticket show':
      return show_ticket(inv);
    case 'ticket preview':
      return (await import('../tickets/card_cli/index.ts')).run_card_command(inv);
    case 'ticket propose': {
      const tid = own_ticket(inv);
      const body = await read_text(inv, { inline: 'message', label: 'proposal' });
      const card = v.card == null ? null : await read_card_file(inv, tid, v.card);
      const { missing = [], ...filed } = await send_proposal_files(
        inv,
        tid,
        body!,
        card?.structure,
      );
      const json_body: Record<string, unknown> = {
        ...filed,
        ...(card && { card }),
        // Always sent: a request without it comes from a CLI that cannot name a note.
        read_note: v.read_note ?? null,
      };
      if (v.stage != null) json_body.expected_stage = v.stage;
      data = await send(inv, 'POST', `/api/tickets/${tid}/propose`, { json_body });
      const parts = Object.entries((data.filed_parts ?? {}) as FiledParts)
        .filter(([, ids]) => ids.length)
        .map(([what, ids]) => ` ${what[0]!.toUpperCase()}${what.slice(1)}: ${ids.join(', ')}.`);
      const left_out = missing.length
        ? `\nThe page shows without these files, because they were not found or are not files of this page's owner: ${missing.join(', ')}.`
        : '';
      const now_at =
        data.stage && data.stage !== data.filed_stage
          ? `\nThe Ticket is now at ${scalar(data.stage)}.`
          : '';
      const answer = data.pending_proposal
        ? review_notice(data)
        : `proposed on ${scalar(data.id)} at ${scalar(data.filed_stage)}${parts.length ? '.' : ''}`;
      return emit(data, as_json, `${answer}${parts.join('')}${left_out}${now_at}`);
    }
    case 'ticket approve':
      return approve(inv);
    case 'ticket send-back':
      return send_back(inv);
    case 'ticket move-review':
      return move_review(inv);
    case 'ticket backlog':
    case 'ticket resume': {
      const action = path.split(' ')[1];
      data = await send(inv, 'POST', `/api/tickets/${v.ticket_id}/${action}`, { json_body: {} });
      return emit(data, as_json, action === 'backlog' ? 'Ticket backlogged.' : 'Ticket resumed.');
    }
    case 'ticket delete':
      data = await send(inv, 'DELETE', `/api/tickets/${v.ticket_id}`);
      return emit(data, as_json, `${scalar(v.ticket_id)} permanently deleted`);
    case 'ticket list':
      return list_tickets(inv);
    case 'ticket edit': {
      const tid = ticket_id(inv, v.ticket_id);
      const body = await read_json_input(inv, 'Ticket edit input');
      if (!Object.keys(body).length)
        fail_validation(inv, 'Ticket edit input must contain at least one field');
      await read_design_files(inv, body.add_stages);
      await use_reviewer_account_ids(inv, body, async () => {
        const detail = await send(inv, 'GET', '/api/tickets', {
          params: { detail: 'full', id: tid },
        });
        return detail.machine_id ?? null;
      });
      data = await send(inv, 'PATCH', `/api/tickets/${tid}`, { json_body: body });
      return emit(
        data,
        as_json,
        `${scalar(data.id)} edited${data.stage_change_receipt ? `\n${data.stage_change_receipt}` : ''}`,
      );
    }
    case 'ticket history': {
      const tid = ticket_id(inv, v.ticket_id);
      if (v.after != null && v.before != null)
        fail_validation(inv, 'history reads one direction: --after or --before');
      const detail = await send(inv, 'GET', '/api/tickets', {
        params: { detail: 'full', id: tid },
      });
      const cid = v.previous
        ? (detail.conversation_history as Body[])
            .map((entry) => entry.conversation_id)
            .filter((id) => id !== detail.conversation_id)
            .at(-1)
        : detail.conversation_id;
      if (!cid && v.previous)
        fail_validation(inv, 'the Ticket has no previous Worker conversation', {
          no_route: 'No earlier Worker conversation exists for this Ticket.',
        });
      if (!cid)
        fail_validation(inv, 'the Ticket has no current Worker conversation', {
          no_route: 'Use --previous to read an earlier Worker conversation, if one exists.',
        });
      const params =
        v.after != null
          ? { after: v.after, limit: v.limit }
          : drop_none({ limit: v.limit, before: v.before });
      const page = await send(inv, 'GET', `/api/conversation/conversations/${cid}/history`, {
        params: as_json ? params : { ...params, message_rows: 1 },
      });
      if (as_json)
        return emit(
          { ticket_id: tid, conversation_id: cid, events: page.events, has_more: page.has_more },
          true,
          '',
        );
      const rows = response_field(inv, page, 'message_rows');
      return raw(history_text(tid, page.events, rows, !!page.has_more, v.after) + '\n');
    }
    case 'ticket recheck-worker-cleanup':
      data = await send(inv, 'POST', `/api/tickets/${v.ticket_id}/recheck-worker-cleanup`, {
        json_body: {},
      });
      return emit(
        data,
        as_json,
        `Worker cleanup ${data.complete ? 'complete' : 'not proven'}: ${scalar(data.reason)}`,
      );
    case 'ticket rerun':
      data = await send(inv, 'POST', `/api/tickets/${ticket_id(inv, v.ticket_id)}/restart-worker`, {
        json_body: { rerun_command: true },
      });
      return emit(data, as_json, rerun_text(data));
    case 'ticket repository add': {
      const tid = ticket_id(inv, v.ticket_id);
      const named = (item: Body) => item.name.toLowerCase() === v.name.toLowerCase();
      data = await send(inv, 'POST', `/api/tickets/${tid}/repositories`, {
        json_body: { name: v.name },
      });
      // The first copy of a large repository takes minutes.
      while (data.repositories.find(named)?.state === 'getting') {
        await delay(REPOSITORY_POLL_MS);
        data = await send(inv, 'GET', `/api/tickets/${tid}/code`);
      }
      const added = data.repositories.find(named);
      if (!added)
        fail_validation(
          inv,
          `${v.name} was not added. ${data.addable.find(named)?.failure ?? 'Try again.'}`,
        );
      return emit(
        added,
        as_json,
        added.state === 'waiting'
          ? `${added.name} is part of ${tid}. Its machine did not answer, so the next start of the Worker gets the checkout.`
          : `${added.name} is part of ${tid}. Its folder is ${added.folder}/ in the Ticket folder, beside worktree/.`,
      );
    }
    case 'ticket repository remove': {
      const tid = ticket_id(inv, v.ticket_id);
      data = await send(
        inv,
        'DELETE',
        `/api/tickets/${tid}/repositories/${encodeURIComponent(v.name)}`,
      );
      return emit(data, as_json, `${v.name} is not part of ${tid} now.`);
    }
    case 'ticket restart-worker': {
      if ((v.backend == null) !== (v.model == null))
        fail_validation(inv, 'restart-worker needs --backend and --model together, or neither');
      const body: Body =
        v.backend != null
          ? {
              employee_backend: v.backend,
              employee_launch_model: v.model,
              employee_launch_reasoning_effort: v.reasoning_effort,
            }
          : {};
      if (v.account != null) {
        const detail = await send(inv, 'GET', '/api/tickets', {
          params: { detail: 'full', id: v.ticket_id },
        });
        // The account can stand alone. The server takes the whole choice, so the rest stays.
        if (v.backend == null)
          Object.assign(body, {
            employee_backend: detail.employee_backend,
            employee_launch_model: detail.employee_launch_model,
            employee_launch_reasoning_effort:
              v.reasoning_effort ?? detail.employee_launch_reasoning_effort,
          });
        body.employee_account_id = await account_id_for(
          inv,
          body.employee_backend,
          v.account,
          detail.machine_id ?? null,
        );
      }
      if (v.backend != null && v.account == null)
        body.employee_account_id = await account_id_for(inv, v.backend, null, null);
      data = await send(inv, 'POST', `/api/tickets/${v.ticket_id}/restart-worker`, {
        json_body: body,
      });
      if (data.reruns_command) return emit(data, as_json, rerun_text(data));
      const configuration = data.employee_configuration;
      const account = await account_name(inv, configuration.employee_account_id);
      const launch =
        `${scalar(configuration.employee_backend)} ${model_name(configuration.employee_launch_model ?? '')}` +
        (account === null ? '' : `, account "${account}"`);
      let human = data.step_queued
        ? data.step_waits_for === null
          ? `${scalar(v.ticket_id)} restarted on ${scalar(launch)}. Its fresh step starts automatically.`
          : `${scalar(v.ticket_id)} restarted on ${scalar(launch)}. Its fresh step waits: ${scalar(data.step_waits_for)}`
        : `${scalar(v.ticket_id)} restarted on ${scalar(launch)}. No step is due at its current Stage.`;
      if (data.revision_restarted_in_fresh_conversation)
        human +=
          '\nThe revision continues in a fresh conversation. The old working context is gone, and only the revision feedback carries over.';
      return emit(data, as_json, human);
    }
    case 'ticket block':
    case 'ticket unblock': {
      data = await send(
        inv,
        path === 'ticket block' ? 'PUT' : 'DELETE',
        `/api/collections/blockers/${v.ticket_id}/${v.blocker_id}`,
      );
      return emit(
        data,
        as_json,
        path === 'ticket block'
          ? `${scalar(v.ticket_id)} blocked by ${scalar(v.blocker_id)}`
          : `${scalar(v.ticket_id)} unblocked from ${scalar(v.blocker_id)}`,
      );
    }
    case 'ticket assign': {
      if (!!v.chief === (v.manager_id != null))
        fail_validation(inv, 'use exactly one of --chief or --manager');
      const parent = v.chief
        ? { kind: 'chief', id: 'chief' }
        : { kind: 'manager', id: v.manager_id };
      data = await send(inv, 'PATCH', `/api/tickets/${v.ticket_id}`, {
        json_body: { manager: parent },
      });
      return emit(data, as_json, `${scalar(v.ticket_id)} assigned`);
    }
    case 'manager create': {
      const body: Body = {
        title: v.title,
        frame: v.frame_file != null ? await read_named_file(inv, v.frame_file) : '',
      };
      if ((v.backend == null) !== (v.model == null))
        fail_validation(inv, 'manager create needs --backend and --model together, or neither');
      if (v.backend != null) {
        body.employee_backend = v.backend;
        body.employee_launch_model = v.model;
        body.employee_launch_reasoning_effort = v.reasoning_effort ?? null;
      } else if (v.reasoning_effort != null) {
        fail_validation(inv, 'manager create needs --backend and --model with --reasoning-effort');
      }
      if (v.account != null) {
        if (v.backend == null)
          fail_validation(inv, 'manager create needs --backend and --model with --account');
        body.employee_account_id = await account_id_for(
          inv,
          v.backend,
          v.account,
          await home_machine_id(inv),
        );
      }
      if (v.project != null) body.project = v.project;
      if (v.backend != null && v.account == null)
        body.employee_account_id = await account_id_for(inv, v.backend, null, null);
      if (v.project_id != null) body.project_id = v.project_id;
      data = await send(inv, 'POST', '/api/managers', { json_body: body });
      let human = `Created manager ${scalar(data.id)}.`;
      if (data.startup == null) human += ' Idle (no frame).';
      else {
        const startup = data.startup;
        const fate = startup.fate;
        human += ` Startup ${scalar(fate)}.`;
        if (fate === 'queued' && startup.queue_position != null)
          human += ` Queue position: ${scalar(startup.queue_position)}.`;
        if (['refused', 'uncertain', 'failed'].includes(fate)) {
          const reason = startup.refusal_reason || startup.error;
          if (reason) human += ` ${scalar(reason)}`;
          human += `\nThe manager is saved. Inspect: ${CLI_COMMAND} manager show ${scalar(data.id)}`;
          human += ['uncertain', 'failed'].includes(fate)
            ? '\nCheck its conversation before any resend. Do not create it again.'
            : `\nRetry on this manager: ${CLI_COMMAND} send-message --manager ${scalar(data.id)} --message "Start now."`;
        }
      }
      return emit(data, as_json, human);
    }
    case 'manager configure': {
      if ((v.backend == null) !== (v.model == null))
        fail_validation(inv, 'manager configure needs --backend and --model together');
      if (v.backend == null && v.account == null)
        fail_validation(inv, 'manager configure needs --backend and --model, or --account');
      if (v.backend == null && v.reasoning_effort != null)
        fail_validation(
          inv,
          'manager configure needs --backend and --model with --reasoning-effort',
        );
      const settings = `/api/managers/${v.manager_id}/launch-defaults`;
      // The account can stand alone. The server takes the whole choice, so the rest stays as saved.
      const body: Body =
        v.backend == null
          ? await send(inv, 'GET', settings)
          : {
              employee_backend: v.backend,
              employee_launch_model: v.model,
              employee_launch_reasoning_effort: v.reasoning_effort ?? null,
            };
      if (v.account != null) {
        const detail = await send(inv, 'GET', '/api/managers', {
          params: { detail: 'full', id: v.manager_id },
        });
        body.employee_account_id = await account_id_for(
          inv,
          body.employee_backend,
          v.account,
          detail.machine_id ?? null,
        );
      }
      if (v.backend != null && v.account == null)
        body.employee_account_id = await account_id_for(inv, v.backend, null, null);
      data = await send(inv, 'PUT', settings, { json_body: body });
      return emit(
        data,
        as_json,
        v.account == null
          ? `${scalar(v.manager_id)} launch settings saved. They apply to the next message and do not interrupt a running turn.`
          : `${scalar(v.manager_id)} launch settings saved. A present conversation stays on its account. To continue on "${v.account}": ${CLI_COMMAND} manager reset ${scalar(v.manager_id)}`,
      );
    }
    case 'manager list':
      return list_managers(inv);
    case 'manager order': {
      if ((v.before == null) === (v.after == null))
        fail_validation(inv, 'Choose exactly one of --before or --after');
      data = await send(inv, 'PATCH', `/api/managers/${v.manager_id}/order`, {
        json_body: v.before != null ? { before: v.before } : { after: v.after },
      });
      return emit(
        data,
        as_json,
        lines(
          data.managers,
          (row) => `${scalar(row.id)} ${scalar(row.title)}${row.settled ? ' (settled)' : ''}`,
        ),
      );
    }
    case 'manager show':
      return manager_show(inv);
    case 'manager delete':
      if (!v.yes) fail_validation(inv, 'permanent deletion requires --yes');
      if (v.tickets_to != null && v.delete_tickets)
        fail_validation(inv, 'use only one of --tickets-to or --delete-tickets');
      data = await send(inv, 'DELETE', `/api/managers/${v.manager_id}`, {
        params: drop_none({
          tickets_to: v.tickets_to,
          delete_tickets: v.delete_tickets ? true : null,
        }),
      });
      return emit(
        data,
        as_json,
        `${scalar(v.manager_id)} permanently deleted` +
          (data.moved_ticket_ids?.length
            ? `. ${plural(data.moved_ticket_ids.length, 'Ticket', 'Tickets')} moved to ${scalar(v.tickets_to ?? 'chief')}`
            : '') +
          (data.deleted_ticket_ids?.length
            ? `. ${plural(data.deleted_ticket_ids.length, 'Ticket', 'Tickets')} deleted`
            : ''),
      );
    case 'manager archive':
      data = await send(inv, 'POST', `/api/managers/${v.manager_id}/archive`, { json_body: {} });
      return emit(data, as_json, `${scalar(v.manager_id)} and its Workers archived`);
    case 'manager restore':
      data = await send(inv, 'POST', `/api/managers/${v.manager_id}/restore`);
      return emit(data, as_json, `${scalar(v.manager_id)} active`);
    case 'manager set': {
      const value = await read_text(inv, {
        inline: 'value',
        label: `${v.field} value`,
        clearable: true,
      });
      if (v.field === 'title' && value === null) fail_validation(inv, 'title cannot be cleared');
      const field = v.field === 'project-id' ? 'project_id' : v.field;
      data = await send(inv, 'PATCH', `/api/managers/${v.manager_id}`, {
        json_body: { [field]: value },
      });
      return emit(data, as_json, `${scalar(data.id)} ${scalar(v.field)} set`);
    }
    case 'ticket request-recap':
    case 'manager request-recap': {
      const kind = path.split(' ')[0];
      const identity = kind === 'ticket' ? v.ticket_id : v.manager_id;
      data = await send(inv, 'POST', '/api/recap-requests', {
        json_body: { target: { kind, id: identity } },
      });
      return emit(data, as_json, `Recap requested from ${scalar(identity)}.`);
    }
    case 'manager reset':
      await send(inv, 'POST', `/api/managers/${v.manager_id}/conversation/reset`);
      return emit({ ok: true }, as_json, `${scalar(v.manager_id)} has a fresh session`);
    case 'chief reset':
      await send(inv, 'POST', '/api/managers/chief/conversation/reset');
      return emit({ ok: true }, as_json, 'The Boss has a fresh session');
    case 'manager settle':
      data = await send(inv, 'PATCH', `/api/managers/${v.manager_id}/settled`, {
        json_body: { settled: !v.active },
      });
      return emit(
        data,
        as_json,
        `${scalar(v.manager_id)} ${scalar(v.active ? 'active' : 'settled')}`,
      );
    case 'manager artifact list': {
      data = await send(inv, 'GET', `/api/managers/${v.manager_id}/workspace`);
      const artifacts = artifact_paths(data.artifacts).sort();
      return emit({ manager_id: v.manager_id, artifacts }, as_json, lines(artifacts, scalar));
    }
    case 'manager artifact read': {
      const content = await send_text(
        inv,
        'GET',
        `/files/managers/${v.manager_id}/artifacts/${quote(v.artifact_path, true)}`,
      );
      return as_json
        ? emit({ manager_id: v.manager_id, path: v.artifact_path, content }, true, content)
        : raw(content);
    }
    case 'manager artifact write':
      data = await send(
        inv,
        'PUT',
        `/files/managers/${v.manager_id}/artifacts/${quote(v.artifact_path, true)}`,
        {
          json_body: {
            content: await read_text(inv, {
              inline: 'message',
              label: 'artifact text',
              exact: true,
            }),
          },
        },
      );
      return emit(data, as_json, scalar(data.url));
    case 'manager artifact delete':
      data = await send(
        inv,
        'DELETE',
        `/files/managers/${v.manager_id}/artifacts/${quote(v.artifact_path, true)}`,
      );
      return emit(data, as_json, `${scalar(v.artifact_path)} deleted`);
    default:
      throw new Error(`No work command handler for ${path}`);
  }
}
function artifact_paths(entries: Body[]): string[] {
  const paths: string[] = [];
  for (const entry of entries) {
    if (typeof entry.opens === 'string' && entry.opens.startsWith('artifacts/'))
      paths.push(entry.opens.slice(10));
    paths.push(...artifact_paths(entry.children));
  }
  return paths;
}
