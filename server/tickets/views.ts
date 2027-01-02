import { cloud_view } from '../cloud/view.ts';
import { reviewerLabel, NO_FURTHER_REVIEW } from '../shared/identity.ts';
import {
  CHIEF_ID,
  ORDINARY_MANAGERS,
  supervisor_with_id,
  ticket_manager_fields,
  ticket_is_archived,
} from '../managers/supervisors.ts';
import { reviewChoices } from './logic/review_choices.ts';
/** Public Ticket reads. All queries share the caller's read snapshot. */
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import { TICKET_NEEDS } from './contracts.ts';
import type {
  LegacyTicketListFilters,
  Ticket,
  TicketListFilters,
  TicketFieldApproval,
  TicketNeed,
} from './contracts.ts';
import { settled_ticket_group } from './logic/status_presentation.ts';
import { agentApprovalLabel } from './logic/agent_status_words.ts';
import * as data from './data/index.ts';
import { github_blocker } from '../github/data.ts';
import { read_machine } from '../machines/data.ts';
import { blocker_summary } from './data/blocks.ts';
import { current_decision } from './data/step_attempts.ts';
import { review_agents } from '../agent_identity/review_agents.ts';
import type { ReviewConversation } from '../shared/ticketWorkspace.ts';
import { reviewedStage } from '../shared/agentReviewer.ts';
import { filed_card, filed_texts_for_agents, live_pages } from './data/filed_texts.ts';
import { isDeepStrictEqual } from 'node:util';
import { without_part_marks } from './logic/proposal_parts/plain_text.ts';
import { stage_before } from './logic/rules/rounds.ts';
import { stage_line } from './logic/rules/stage_changes.ts';
import { stage_owner_label } from '../worker_types/guidance.ts';
import { workflow_manifest } from '../worker_types/registry.ts';
import { checkPage, pageFacts } from '../list_reads/logic/index.ts';
import type { ListPageRequest } from '../list_reads/contracts.ts';
import { quote_search_term } from '../conversation/search/match.ts';
export type Json = Record<string, unknown>;

export function broken_ticket(sql: ReadSql, id: string): Json | null {
  const row = sql.get<Record<string, unknown>>(
    `SELECT t.*, p.name AS project_name, m.title AS manager_title, h.name AS machine_name
     FROM tickets t LEFT JOIN ${ORDINARY_MANAGERS} m ON m.id=t.manager_id LEFT JOIN machines h USING(machine_id)
     LEFT JOIN projects p ON p.id=t.project_id WHERE t.id=?`,
    [id],
  );
  if (!row?.integrity_error_reason) return null;
  const structural = new Set([
    'PlannerError: unknown worker type (worker_type)',
    'PlannerError: stage outside the linear order (stage)',
    "PlannerError: ceiling outside the type's range (ceiling)",
    'PlannerError: ceiling holder does not exist (ceiling_holder)',
    'PlannerError: a Ticket cannot hold its own ceiling (ceiling_holder)',
    'PlannerError: corrupt ticket field state (fields or proposal)',
    'PlannerError: invalid stored Ticket structure',
    'JSONDecodeError: malformed stored JSON',
    'KeyError: missing stored Ticket member',
    'TypeError: invalid stored Ticket member type',
    'ValueError: invalid stored Ticket member value',
  ]);
  const reason = structural.has(String(row.integrity_error_reason))
    ? row.integrity_error_reason
    : 'TicketIntegrityError: structural fault reason unavailable';
  return {
    id: row.id,
    machine_id: row.machine_id,
    machine_name: row.machine_name,
    title: row.title,
    worker_type: row.worker_type,
    stage: row.stage,
    ticket_status: 'errored',
    integrity_error: { reason },
    recap: row.recap,
    recap_updated_at: row.recap_updated_at,
    recap_stage_changed: Boolean(row.recap_stage_changed),
    conversation_id: row.conversation_id,
    ...ticket_manager_fields(String(row.manager_id)),
    manager_title: row.manager_title,
    project_id: row.project_id,
    project: row.project_name,
    is_backlogged: Boolean(row.is_backlogged),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
export function blocker_summary_json(summary: ReturnType<typeof blocker_summary>): Json {
  return {
    blocked_by: summary.blocked_by
      .filter((r) => r.active)
      .map((r) => ({
        ticket_id: r.ticket_id,
        title: r.title,
        stage: r.stage,
        href: r.href,
        archived: r.archived,
      })),
  };
}
function approval_label(approval: TicketFieldApproval): string {
  return approval.principal?.kind === 'manager'
    ? approval.display_label
    : agentApprovalLabel(approval, false);
}
/** Also of a removed machine, which is on no list any more. */
export function ticket_machine_name(sql: ReadSql, ticket: Pick<Ticket, 'machine_id'>): string {
  return read_machine(sql, ticket.machine_id).name;
}
export function ticket_json(ticket: Ticket, _now = 0): Json {
  const workflow = workflow_manifest(
    ticket.workflow,
    ticket.worker_type,
    ticket.workflow.specialist_skill,
  );
  return {
    is_backlogged: ticket.is_backlogged,
    manager_archived_at: ticket.manager_archived_at,
    id: ticket.id,
    title: ticket.title,
    worker_type: ticket.worker_type,
    // The Worker reads this too. How the card of a proposal looks is not its concern.
    workflow: { ...workflow, stages: workflow.stages.map(({ design: _design, ...s }) => s) },
    locale: ticket.locale,
    machine_id: ticket.machine_id,
    employee_backend: ticket.employee_backend,
    employee_launch_model: ticket.employee_launch_model,
    employee_launch_reasoning_effort: ticket.employee_launch_reasoning_effort,
    employee_account_id: ticket.employee_account_id,
    stage: ticket.stage,
    deadline: ticket.deadline,
    starting_branch: ticket.starting_branch,
    without_memory: ticket.without_memory,
    slowed_down: ticket.slowed_down,
    project_id: ticket.project_id,
    project: ticket.project_name,
    manager_id: ticket_manager_fields(ticket.manager_id).manager_id,
    manager: supervisor_with_id(ticket.manager_id),
    manager_title: ticket.manager_title,
    recap: ticket.recap,
    recap_updated_at: ticket.recap_updated_at,
    recap_stage_changed: ticket.recap_stage_changed,
    stage_reviewers: ticket.stage_reviewers,
    ceiling: ticket.ceiling,
    ceiling_holder: ticket.ceiling_holder,
    ticket_status: ticket.ticket_status,
    ...(ticket.step_attempt?.error_reason
      ? { worker_error_reason: ticket.step_attempt.error_reason }
      : {}),
    ...(ticket.step_attempt?.error_detail
      ? { worker_error_detail: ticket.step_attempt.error_detail }
      : {}),
    conversation_id: ticket.conversation_id,
    field_values: Object.fromEntries(
      Object.entries(ticket.field_values).map(([field, value]) => [
        field,
        without_part_marks(ticket.id, value),
      ]),
    ),
    field_approvals: Object.fromEntries(
      Object.entries(ticket.field_approvals).map(([field, approval]) => [
        field,
        { ...approval, display_label: approval_label(approval) },
      ]),
    ),
    pending_proposal:
      ticket.pending_proposal === null
        ? null
        : {
            ...ticket.pending_proposal,
            body: without_part_marks(ticket.id, ticket.pending_proposal.body),
            proposal_id: ticket.proposal_id,
          },
    created_at: ticket.created_at,
    updated_at: ticket.updated_at,
  };
}
function reviewer_name(p: Principal | null | undefined, ticket: Ticket): string {
  if (!p) return 'None';
  return p.kind === 'manager' ? `${reviewerLabel(p)} ${ticket.manager_title}` : reviewerLabel(p);
}
/** What an edit did to the stages ahead, for the agent that made it. */
export function stage_change_receipt(before: Ticket, after: Ticket): string {
  const had = new Map(before.workflow.stages.map((s) => [s.id, s]));
  const has = new Set(after.workflow.stages.map((s) => s.id));
  const reviewer = (id: string) => reviewer_name(after.stage_reviewers[id], after);
  let reviews_moved = false;
  const lines = [
    `Before: ${stage_line(before.workflow, before.stage)}`,
    `After: ${stage_line(after.workflow, after.stage)}`,
  ];
  for (const s of after.workflow.stages) {
    const old = had.get(s.id);
    if (!old || !isDeepStrictEqual(old, s))
      lines.push(
        `${old ? 'Changed' : 'Added'}: ${s.label} (${s.id}). ${stage_owner_label(s.ownership_mode)}. Reviewer: ${reviewer(s.id)}.`,
      );
    else if (!isDeepStrictEqual(before.stage_reviewers[s.id], after.stage_reviewers[s.id])) {
      reviews_moved = true;
      lines.push(
        `Reviewer of ${s.label}: ${reviewer(s.id)}. Before: ${reviewer_name(before.stage_reviewers[s.id], before)}.`,
      );
    }
  }
  for (const s of had.values()) if (!has.has(s.id)) lines.push(`Removed: ${s.label} (${s.id}).`);
  lines.push(
    // An agent that sees the ceiling move can think that a later review is lost.
    `Reviewers now: ${after.workflow.stages
      .filter((s) => s.id in after.stage_reviewers)
      .map((s) => `${s.label} ${reviewer(s.id)}`)
      .join(
        ', ',
      )}.${reviews_moved ? '' : ' All other reviews are as before.'} The ceiling is only the first stage with a Reviewer.`,
  );
  if (after.conversation_id)
    lines.push(
      'The Worker gets the change with the message that starts its next turn. If it waits for your answer, send it a message.',
    );
  return lines.join('\n');
}
export function ticket_creation_json(_sql: ReadSql, ticket: Ticket, now: number): Json {
  const stages = ticket.workflow.stages.filter((s) => Object.hasOwn(ticket.stage_reviewers, s.id));
  const parts: string[] = [];
  if (ticket.ceiling === 'done') parts.push(NO_FURTHER_REVIEW + '.');
  for (const s of stages) {
    const p = ticket.stage_reviewers[s.id];
    parts.push(
      p
        ? `Review at ${s.label}. Reviewer ${reviewer_name(p, ticket)}.`
        : `${s.label} · Reviewer None.`,
    );
    if (s.ownership_mode === 'user') parts.push(`${s.label} is a Paired stage.`);
  }
  if (ticket.manager_id !== CHIEF_ID && ticket.project_id === null)
    parts.push('This Ticket has no project, so its Worker gets no code.');
  return { ...ticket_json(ticket, now), supervision_receipt: parts.join(' ') };
}
/** Who decided last, and the note. Regular Staff decides alone below the ceiling, which leaves no note. */
function last_decision(sql: ReadSql, ticket: Ticket): Json | null {
  const decision = current_decision(sql, ticket);
  if (decision !== null) return { ...decision };
  const before = stage_before(ticket.workflow, ticket.stage);
  const field = before?.gating_field ?? null;
  const approval = field === null ? undefined : ticket.field_approvals[field];
  if (field === null || approval === undefined || ['unknown', 'failed'].includes(approval.method))
    return null;
  return {
    decision: approval.method === 'auto_accept' ? 'accepted_automatically' : 'approve',
    field,
    field_label: ticket.workflow.fields.find(({ id }) => id === field)?.label ?? field,
    proposal_id: null,
    actor: approval.principal,
    actor_label: approval_label(approval),
    message: null,
    attachment_count: 0,
    delivery: null,
  };
}
export function review_conversations(sql: ReadSql, ticket_id: string): ReviewConversation[] {
  return review_agents(sql, ticket_id)
    .map(({ id, conversation_id }) => {
      const { stage, agent } = reviewedStage(id);
      const { created_at } = sql.get<{ created_at: number }>(
        'SELECT created_at FROM conversations WHERE conversation_id=?',
        [conversation_id],
      )!;
      return { stage, reviewer: agent, conversation_id, created_at };
    })
    .sort((a, b) => a.created_at - b.created_at);
}
/** Only a wait that a person or a machine update can end is on the page. */
export function github_wait(sql: ReadSql, ticket: Ticket): Json {
  const reason =
    ticket.step_attempt?.state === 'queued' && !ticket.is_backlogged
      ? github_blocker(sql, ticket.id, ticket.machine_id)
      : null;
  return reason === null ? {} : { github_wait: reason };
}
export function ticket_detail(sql: ReadSql, id: string, now: number, reader: Principal): Json {
  const broken = broken_ticket(sql, id);
  if (broken) return broken;
  const ticket = data.read_ticket(sql, id),
    summary = blocker_summary(sql, id),
    detail = ticket_json(ticket, now),
    pending = ticket.pending_proposal;
  // The iPhone app draws the card. An agent reads the filed text.
  const card = pending && reader.kind === 'owner' && filed_card(sql, ticket, pending.field)?.card;
  const pages =
    pending && reader.kind === 'owner' ? live_pages(sql, id, pending.field, pending.body) : [];
  const result = {
    ...detail,
    machine_name: ticket_machine_name(sql, ticket),
    cloud: cloud_view(sql, ticket.machine_id),
    ...github_wait(sql, ticket),
    ...((card || pages.length) && {
      pending_proposal: {
        ...(detail.pending_proposal as Json),
        ...(card && { card }),
        ...(pages.length && { pages }),
      },
    }),
    decision: last_decision(sql, ticket),
    ...filed_texts_for_agents(sql, ticket),
    record_sha256: data.ticket_record_sha256(sql, id),
    blocked: summary.blocked,
    ...reviewChoices(ticket, reader),
    employee_configuration_editable: data.employee_configuration_editable(ticket),
    conversation_history: sql.all<{ conversation_id: string; created_at: number }>(
      'SELECT tc.conversation_id,c.created_at FROM ticket_conversations tc JOIN conversations c ON c.conversation_id=tc.conversation_id WHERE tc.ticket_id=? ORDER BY c.created_at,tc.conversation_id',
      [id],
    ),
    /** Oldest first. A stage has two when its review moved from one agent to another. */
    review_conversations: review_conversations(sql, id),
  };
  return summary.blocked ? { ...result, blocker_summary: blocker_summary_json(summary) } : result;
}
export function list_tickets(
  sql: ReadSql,
  now: number,
  stage: string | null,
  project_id: string | null,
  manager_id: string | null,
): Json[] {
  const clauses: string[] = [],
    params: string[] = [];
  if (stage !== null) {
    clauses.push(
      "(t.stage=? OR EXISTS(SELECT 1 FROM json_each(t.workflow_json,'$.stages') s WHERE json_extract(s.value,'$.id')=t.stage AND json_extract(s.value,'$.repeats')=?))",
    );
    params.push(stage, stage);
  }
  if (project_id !== null) {
    clauses.push('t.project_id=?');
    params.push(project_id);
  }
  if (manager_id !== null) {
    clauses.push('t.manager_id=?');
    params.push(manager_id);
  }
  return sql
    .all<{ id: string }>(
      'SELECT t.id FROM tickets t' +
        (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') +
        ' ORDER BY t.done_at IS NOT NULL,t.done_at DESC,t.created_at,t.id',
      params,
    )
    .map((r) => broken_ticket(sql, r.id) ?? ticket_json(data.read_ticket(sql, r.id), now));
}
interface SummaryRecord {
  done_at: number | null;
  id: string;
  value: string;
  project_name: string | null;
  manager_title: string | null;
  machine_name: string | null;
  recap: string;
  field_values: string;
  pending_proposal: string | null;
}
/** The filters that the `tickets` table indexes answer. Null keeps both kinds of Ticket. */
interface ListedTickets {
  manager: LegacyTicketListFilters['manager'];
  manager_id: string | null;
  project_id: string | null;
  machine_id: string | null;
  worker_types: readonly string[];
  with_archived: boolean;
  done: boolean | null;
  is_backlogged: boolean | null;
}
/** Open work of an archived Manager. Only a list of that Manager, or of everything, has it. */
const PUT_AWAY = `t.stage<>'done' AND ${ticket_is_archived('t')}`;
/** A broken Ticket passes `done`, `is_backlogged`, and `worker_types`: each list decides itself if it shows one. */
function listed_where(
  listed: ListedTickets,
  include_broken = true,
): { where: string; params: string[] } {
  const clauses = ['TRUE'],
    params: string[] = [],
    settled: string[] = [];
  if (listed.manager) {
    clauses.push('t.manager_id=?');
    params.push(listed.manager.id);
  }
  if (listed.manager_id !== null) {
    clauses.push('t.manager_id=?');
    params.push(listed.manager_id);
  }
  if (listed.project_id !== null) {
    clauses.push('t.project_id=?');
    params.push(listed.project_id);
  }
  if (listed.machine_id !== null) {
    clauses.push('t.machine_id=?');
    params.push(listed.machine_id);
  }
  if (listed.worker_types.length === 1) {
    clauses.push(
      include_broken
        ? '(t.integrity_error_reason IS NOT NULL OR t.worker_type=?)'
        : 't.worker_type=?',
    );
    params.push(listed.worker_types[0]!);
  } else if (listed.worker_types.length > 1) {
    const match = 't.worker_type IN (SELECT value FROM json_each(?))';
    clauses.push(include_broken ? `(t.integrity_error_reason IS NOT NULL OR ${match})` : match);
    params.push(JSON.stringify(listed.worker_types));
  }
  if (!listed.with_archived) clauses.push(`NOT (${PUT_AWAY})`);
  if (listed.done !== null) settled.push(listed.done ? "t.stage='done'" : "t.stage<>'done'");
  if (listed.is_backlogged !== null)
    settled.push(listed.is_backlogged ? 't.is_backlogged' : 'NOT t.is_backlogged');
  if (settled.length)
    clauses.push(`(t.integrity_error_reason IS NOT NULL OR (${settled.join(' AND ')}))`);
  return { where: clauses.join(' AND '), params };
}
/** A long search with repeated words costs the text index more than a read of all text. */
const LONGEST_INDEXED_SEARCH = 200;
/**
 * The search in the query language of the text index, or null if all text must be read. The index
 * finds no text under three characters or across two fields, and its language stops at a NUL.
 */
function text_index_match(search: string): string | null {
  return [...search].length < 3 || search.length > LONGEST_INDEXED_SEARCH || /[\n\0]/.test(search)
    ? null
    : quote_search_term(search);
}
function summary_records(
  sql: ReadSql,
  search: string | null,
  listed: ListedTickets,
  limit_offset?: { limit: number; offset: number },
): SummaryRecord[] {
  const match = search ? text_index_match(search) : null;
  const text = search && match === null ? ',t.recap,t.field_values,t.pending_proposal' : '';
  const { where, params } = listed_where(listed);
  // A broken Ticket shows other text than it stores, so each list searches it itself.
  const found =
    match === null
      ? ''
      : ' AND (t.integrity_error_reason IS NOT NULL OR t.id IN (SELECT ticket_id FROM ticket_search_documents WHERE id IN (SELECT rowid/4 FROM ticket_search WHERE ticket_search MATCH ?)))';
  const paging = limit_offset ? ' LIMIT ? OFFSET ?' : '';
  const all_params: (string | number)[] = match === null ? [...params] : [...params, match];
  if (limit_offset) all_params.push(limit_offset.limit, limit_offset.offset);
  if (limit_offset && match === null) {
    // Pick and order the page from the covering index first, then look up JSON and joins only for
    // the rows on this page.
    return sql.all<SummaryRecord>(
      `SELECT t.id,r.value,t.done_at,p.name AS project_name,m.title AS manager_title,h.name AS machine_name FROM (SELECT t.id,t.done_at,t.created_at,t.manager_id FROM tickets t INDEXED BY idx_tickets_list WHERE ${where} AND EXISTS (SELECT 1 FROM navigation_records r WHERE r.kind='ticket' AND r.id=t.id) ORDER BY t.done_at IS NOT NULL,t.done_at DESC,t.created_at,t.id LIMIT ? OFFSET ?) t CROSS JOIN navigation_records r INDEXED BY sqlite_autoindex_navigation_records_1 ON r.kind='ticket' AND r.id=t.id LEFT JOIN ${ORDINARY_MANAGERS} m ON m.id=t.manager_id LEFT JOIN projects p ON p.id=json_extract(r.value,'$.project_id') LEFT JOIN machines h ON h.machine_id=json_extract(r.value,'$.machine_id') ORDER BY t.done_at IS NOT NULL,t.done_at DESC,t.created_at,t.id`,
      all_params,
    );
  }
  // The index picks and orders the Tickets, then each summary is one lookup. Left to choose, SQLite
  // walks through the long text of every Ticket to its `done_at`, or builds an index of every
  // summary for one request. So the query names both steps.
  return sql.all<SummaryRecord>(
    `SELECT t.id,r.value,t.done_at,p.name AS project_name,m.title AS manager_title,h.name AS machine_name${text} FROM tickets t INDEXED BY idx_tickets_list CROSS JOIN navigation_records r INDEXED BY sqlite_autoindex_navigation_records_1 ON r.kind='ticket' AND r.id=t.id LEFT JOIN ${ORDINARY_MANAGERS} m ON m.id=t.manager_id LEFT JOIN projects p ON p.id=json_extract(r.value,'$.project_id') LEFT JOIN machines h ON h.machine_id=json_extract(r.value,'$.machine_id') WHERE ${where}${found} ORDER BY t.done_at IS NOT NULL,t.done_at DESC,t.created_at,t.id${paging}`,
    all_params,
  );
}
function summary_record_count(sql: ReadSql, listed: ListedTickets): number {
  const { where, params } = listed_where(listed);
  return sql.get<{ count: number }>(
    `SELECT count(*) AS count FROM tickets t CROSS JOIN navigation_records r ON r.kind='ticket' AND r.id=t.id WHERE ${where}`,
    params,
  )!.count;
}
/** How many done and backlogged Tickets a live list hides, when index filters suffice. */
function hidden_counts(
  sql: ReadSql,
  filters: Pick<
    ListedTickets,
    'manager' | 'manager_id' | 'project_id' | 'machine_id' | 'worker_types'
  >,
): { backlog: number; done: number } {
  const { where, params } = listed_where(
    {
      ...filters,
      with_archived: filters.manager !== null || filters.manager_id !== null,
      done: null,
      is_backlogged: null,
    },
    false,
  );
  return sql.get<{ backlog: number; done: number }>(
    `SELECT COUNT(*) FILTER (WHERE t.stage<>'done' AND t.is_backlogged) AS backlog,COUNT(*) FILTER (WHERE t.stage='done') AS done FROM tickets t WHERE ${where} AND t.integrity_error_reason IS NULL`,
    params,
  )!;
}
function summary_row(row: SummaryRecord, v: Json): Json {
  return {
    is_backlogged: Boolean(v.is_backlogged),
    id: row.id,
    title: v.title,
    locale: v.locale,
    machine_id: v.machine_id,
    machine_name: row.machine_name,
    worker_type: v.worker_type,
    stage: v.stage,
    ticket_status: v.ticket_status,
    project_id: v.project_id,
    project: row.project_name,
    manager_id: v.manager_id,
    manager: { kind: v.manager_kind, id: v.manager_id ?? 'chief' },
    manager_title: row.manager_title,
    recap: v.recap,
    recap_preview: v.recap_preview,
    recap_updated_at: v.recap_updated_at,
    recap_stage_changed: Boolean(v.recap_stage_changed),
  };
}
/** A Ticket in a new round of a stage is also at that stage. */
function at_stage(sql: ReadSql, id: string, stage: string, named: readonly string[]): boolean {
  if (named.includes(stage)) return true;
  if (!/_\d+$/.test(stage)) return false;
  const row = sql.get<{ repeats: string | null }>(
    "SELECT json_extract(s.value,'$.repeats') AS repeats FROM tickets t,json_each(t.workflow_json,'$.stages') s WHERE t.id=? AND json_extract(s.value,'$.id')=t.stage",
    [id],
  );
  return !!row?.repeats && named.includes(row.repeats);
}
function in_manager(filters: { manager: LegacyTicketListFilters['manager'] }, v: Json): boolean {
  return (
    !filters.manager ||
    (v.manager_kind === filters.manager.kind &&
      (filters.manager.kind !== 'manager' || v.manager_id === filters.manager.id))
  );
}
/**
 * The list read as it was before need words, for a request that names no `scope` and no `needs`.
 * Its callers are the installed iPhone app and older `staff` CLIs, which send the flags.
 */
export function list_ticket_summaries_by_flags(
  sql: ReadSql,
  page: ListPageRequest,
  filters: LegacyTicketListFilters,
  project_id: string | null,
  manager_id: string | null,
): { tickets: Json[]; page: ReturnType<typeof pageFacts> } {
  checkPage(page);
  const matches: Json[] = [];
  const live_only = filters.active || !filters.include_terminal;
  const listed: ListedTickets = {
    manager: filters.manager,
    manager_id,
    project_id,
    machine_id: null,
    worker_types: filters.worker_types,
    with_archived: filters.manager !== null || manager_id !== null,
    done: live_only
      ? false
      : filters.stages.length === 1 && filters.stages[0] === 'done'
        ? true
        : null,
    is_backlogged: filters.active ? false : filters.is_backlogged,
  };
  const sql_paged =
    !filters.active &&
    filters.search === null &&
    filters.ticket_statuses.length === 0 &&
    filters.excluded_ticket_statuses.length === 0 &&
    filters.excluded_stages.length === 0 &&
    (filters.stages.length === 0 || (filters.stages.length === 1 && filters.stages[0] === 'done'));
  const total = sql_paged ? summary_record_count(sql, listed) : null;
  const records =
    total === 0
      ? []
      : summary_records(
          sql,
          filters.search,
          listed,
          sql_paged ? { limit: page.limit, offset: page.offset } : undefined,
        );
  for (const row of records) {
    const v = JSON.parse(row.value) as Json;
    if (!in_manager(filters, v)) continue;
    if (
      (project_id !== null && v.project_id !== project_id) ||
      (manager_id !== null && v.manager_id !== manager_id)
    )
      continue;
    const status = String(v.ticket_status);
    if (
      (filters.ticket_statuses.length && !filters.ticket_statuses.includes(status)) ||
      filters.excluded_ticket_statuses.includes(status)
    )
      continue;
    if (filters.active && (v.terminal || v.is_backlogged)) continue;
    if ('integrity_error' in v) {
      const broken = broken_ticket(sql, row.id)!;
      if (
        filters.search !== null &&
        !JSON.stringify(broken).toLowerCase().includes(filters.search.toLowerCase())
      )
        continue;
      matches.push(broken);
      continue;
    }
    if (filters.is_backlogged !== null && Boolean(v.is_backlogged) !== filters.is_backlogged)
      continue;
    if (filters.worker_types.length && !filters.worker_types.includes(String(v.worker_type)))
      continue;
    if (!filters.include_terminal && v.terminal) continue;
    if (
      (filters.stages.length && !at_stage(sql, row.id, String(v.stage), filters.stages)) ||
      (filters.excluded_stages.length &&
        at_stage(sql, row.id, String(v.stage), filters.excluded_stages))
    )
      continue;
    if (filters.search) {
      // The text index also holds the text of stages that the workflow no longer declares.
      const ticket = data.read_ticket(sql, row.id);
      const text = [
        v.title,
        ticket.recap,
        ...ticket.workflow.fields
          .filter((field) => Object.hasOwn(ticket.field_values, field.id))
          .map((field) => ticket.field_values[field.id]),
        ticket.pending_proposal?.body ?? '',
      ].join('\n');
      if (!text.toLowerCase().includes(filters.search.toLowerCase())) continue;
    }
    // The iPhone orders loaded rows by activity_at, then by title.
    matches.push({
      ...summary_row(row, v),
      activity_at: row.done_at ?? v.updated_at,
    });
  }
  const tickets = sql_paged ? matches : matches.slice(page.offset, page.offset + page.limit);
  return { tickets, page: pageFacts(total ?? matches.length, tickets.length, page) };
}
export interface TicketSummaryMatch {
  row: Json;
  /** Done uses completion time. Other needs use recent activity. */
  activity: number;
}
/**
 * Every Ticket summary that matches the filters, before need filtering and paging. A done or
 * backlogged match already carries `needs`, which reads no conversation. `not_shown` counts,
 * for the live scope, the done and backlogged Tickets that match every other filter.
 */
export function list_ticket_summaries(
  sql: ReadSql,
  filters: TicketListFilters,
  project_id: string | null,
  manager_id: string | null,
): { matches: TicketSummaryMatch[]; not_shown: { backlog: number; done: number } | null } {
  const matches: TicketSummaryMatch[] = [];
  const not_shown = filters.scope === 'live' ? { backlog: 0, done: 0 } : null;
  const wanted = (need: TicketNeed) => !filters.needs.length || filters.needs.includes(need);
  // A live list only counts the Tickets it hides. When only indexed column filters apply, SQL
  // counts them without reading summaries. Any other filter needs each summary, and the loop counts.
  const indexed_machine_id =
    filters.machine_id !== null &&
    !!sql.get('SELECT 1 FROM machines WHERE machine_id=?', [filters.machine_id])
      ? filters.machine_id
      : null;
  const count_by_index =
    not_shown !== null &&
    (filters.machine_id === null || indexed_machine_id !== null) &&
    !filters.unblocked &&
    !filters.stages.length &&
    !filters.excluded_stages.length &&
    !filters.search;
  if (count_by_index) {
    const hidden = hidden_counts(sql, {
      manager: filters.manager,
      manager_id,
      project_id,
      machine_id: indexed_machine_id,
      worker_types: filters.worker_types,
    });
    if (wanted('backlog')) not_shown.backlog = hidden.backlog;
    if (wanted('done')) not_shown.done = hidden.done;
  }
  const records = summary_records(sql, filters.search, {
    manager: filters.manager,
    manager_id,
    project_id,
    machine_id: indexed_machine_id,
    worker_types: filters.worker_types,
    with_archived: filters.scope === 'all' || filters.manager !== null || manager_id !== null,
    done:
      filters.scope === 'done'
        ? true
        : filters.scope === 'backlog' || count_by_index
          ? false
          : null,
    is_backlogged: filters.scope === 'backlog' ? true : count_by_index ? false : null,
  });
  for (const row of records) {
    const v = JSON.parse(row.value) as Json;
    if (!in_manager(filters, v)) continue;
    if (
      (project_id !== null && v.project_id !== project_id) ||
      (manager_id !== null && v.manager_id !== manager_id)
    )
      continue;
    if (filters.machine_id !== null && v.machine_id !== filters.machine_id) continue;
    if (filters.unblocked && v.blocked !== false) continue;
    const activity = Number(row.done_at ?? v.updated_at ?? v.created_at ?? 0);
    if ('integrity_error' in v) {
      // A broken Ticket needs repair, so it is live whatever its stored Stage or backlog says.
      if (!['live', 'all'].includes(filters.scope) || !wanted('errored')) continue;
      const broken = broken_ticket(sql, row.id)!;
      if (
        filters.search !== null &&
        !JSON.stringify(broken).toLowerCase().includes(filters.search.toLowerCase())
      )
        continue;
      matches.push({ row: broken, activity });
      continue;
    }
    if (filters.worker_types.length && !filters.worker_types.includes(String(v.worker_type)))
      continue;
    if (
      (filters.stages.length && !at_stage(sql, row.id, String(v.stage), filters.stages)) ||
      (filters.excluded_stages.length &&
        at_stage(sql, row.id, String(v.stage), filters.excluded_stages))
    )
      continue;
    const settled_need = settled_ticket_group(v);
    const in_scope = filters.scope === 'all' || filters.scope === (settled_need ?? 'live');
    if (!in_scope && !not_shown) continue;
    if (settled_need !== null && !wanted(settled_need)) continue;
    // The text index already answered a search that it can match.
    if (filters.search && text_index_match(filters.search) === null) {
      // The stored columns hold the whole text, so no row needs a full Ticket read.
      const text = [
        v.title,
        row.recap,
        ...Object.values(JSON.parse(row.field_values) as Record<string, string>),
        row.pending_proposal ? (JSON.parse(row.pending_proposal) as { body: string }).body : '',
      ].join('\n');
      if (!text.toLowerCase().includes(filters.search.toLowerCase())) continue;
    }
    if (not_shown && settled_need !== null) {
      not_shown[settled_need]++;
      continue;
    }
    matches.push({
      row: {
        ...summary_row(row, v),
        ...(settled_need === null ? {} : { needs: settled_need }),
      },
      activity,
    });
  }
  return { matches, not_shown };
}
/**
 * Filter by need, order by need, then most recent activity, then id, and only then page.
 * Every match must already carry `needs`.
 */
export function page_ticket_summaries(
  matches: TicketSummaryMatch[],
  needs: readonly TicketNeed[],
  page: ListPageRequest,
): { tickets: Json[]; page: ReturnType<typeof pageFacts> } {
  checkPage(page);
  const rank = (match: TicketSummaryMatch) => TICKET_NEEDS.indexOf(match.row.needs as TicketNeed);
  const ordered = matches
    .filter((match) => !needs.length || needs.includes(match.row.needs as TicketNeed))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        b.activity - a.activity ||
        (String(a.row.id) < String(b.row.id) ? -1 : String(a.row.id) > String(b.row.id) ? 1 : 0),
    );
  const tickets = ordered.slice(page.offset, page.offset + page.limit).map((match) => match.row);
  return { tickets, page: pageFacts(ordered.length, tickets.length, page) };
}
export function copy_text(sql: ReadSql, id: string): string {
  const broken = broken_ticket(sql, id);
  if (broken) return JSON.stringify(broken);
  const ticket = data.read_ticket(sql, id),
    ownership = ticket.workflow.stages.find((s) => s.id === ticket.stage)?.ownership_mode ?? null,
    summary = blocker_summary(sql, id);
  const show = (value: string | null | undefined) => value || '(none)';
  const field_blocks = ticket.workflow.fields
    .map((f) => `${f.id}:\n${show(ticket.field_values[f.id])}\n\n`)
    .join('');
  const blockers =
    summary.blocked_by
      .filter((r) => r.active)
      .map((r) => `- ${r.title} (${r.ticket_id}, ${r.stage})`)
      .join('\n') || '(none)';
  return `${ticket.title}\nstage: ${ticket.stage}\nemployee_backend: ${ticket.employee_backend}\nowner: ${ownership ?? '(none)'}\n\n${field_blocks}pending proposal:\n${show(ticket.pending_proposal?.body)}\nrecap:\n${show(ticket.recap)}\n\nblocked_by:\n${blockers}\n`;
}
