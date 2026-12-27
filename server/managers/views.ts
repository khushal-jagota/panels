import { cloud_view } from '../cloud/view.ts';
import { manager_conversation_history } from '../conversation/history/read.ts';
import { apply_work_attention } from '../work_attention.ts';
import { ORDINARY_MANAGERS } from './supervisors.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { OWNER, PlannerError } from '../core/contracts.ts';
import type { Manager } from './contracts.ts';
import { read_manager } from './data.ts';
import { previous_manager_id } from './id_replacements.ts';
import { page_json } from './pages.ts';
import { derive_ticket_status } from '../tickets/logic/status_presentation.ts';
import { review_plan } from '../tickets/logic/rules/review_plan.ts';
import { workflow_from_json } from '../worker_types/store.ts';
import { blocked_ticket_ids } from '../tickets/data/blocks.ts';
import { recap_preview } from '../tickets/logic/recap.ts';
import { stage_definition } from '../tickets/logic/rules/stages.ts';
import { checkPage, pageFacts } from '../list_reads/logic/index.ts';
import type { ListPageRequest } from '../list_reads/contracts.ts';
/** An iPhone app from before the frame shows this text, and does not open a Manager without it. */
const GOAL_FOR_OLDER_APPS = "Moved to this Manager's own file.";
export function manager_json(item: Manager): Record<string, unknown> {
  return {
    id: item.id,
    title: item.title,
    settled: item.settled,
    archived_at: item.archived_at,
    goal: GOAL_FOR_OLDER_APPS,
    recap: item.recap,
    recap_updated_at: item.recap_updated_at,
    page_revision: item.page_revision,
    page_character_count: item.page === null ? 0 : Array.from(page_json(item.page)).length,
    project_id: item.project_id,
    project: item.project_name,
    manager: {
      agent_key: item.manager_agent_key,
      launch_configuration: { ...item.manager_launch_configuration },
    },
    created_at: item.created_at,
    updated_at: item.updated_at,
  };
}
export function manager_detail(sql: ReadSql, id: string): Record<string, unknown> {
  const item = read_manager(sql, id).item;
  const result = manager_json(item);
  (result.manager as Record<string, unknown>).conversation_id =
    sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [item.manager_agent_key],
    )?.conversation_id ?? null;
  return result;
}
export function list_managers(
  sql: ReadSql,
  project_id: string | null,
  archived = false,
): Record<string, unknown>[] {
  return sql
    .all<{ id: string }>(
      `SELECT id FROM ${ORDINARY_MANAGERS} WHERE archived_at IS ${archived ? 'NOT NULL' : 'NULL'}` +
        (project_id === null ? '' : ' AND project_id=?') +
        ` ORDER BY ${archived ? 'archived_at DESC' : 'sidebar_position'},id`,
      project_id === null ? [] : [project_id],
    )
    .map((row) => manager_detail(sql, row.id));
}
export function list_manager_summaries(
  sql: ReadSql,
  page: ListPageRequest,
  filters: {
    project_id: string | null;
    search: string | null;
    settled: boolean | null;
    archived?: boolean;
  },
) {
  checkPage(page);
  const archived = filters.archived ?? false;
  const clauses: string[] = [];
  const values: (string | number)[] = [];
  if (filters.project_id !== null) {
    clauses.push('project_id=?');
    values.push(filters.project_id);
  }
  if (filters.search) {
    clauses.push('instr(lower(title), lower(?)) > 0');
    values.push(filters.search);
  }
  const matching = clauses.map((clause) => ` AND ${clause}`).join('');
  const count_where = (state: string) =>
    sql.get<{ count: number }>(
      `SELECT count(*) AS count FROM ${ORDINARY_MANAGERS} WHERE ${state}${matching}`,
      values,
    )!.count;
  const state = archived
    ? 'archived_at IS NOT NULL'
    : 'archived_at IS NULL' +
      (filters.settled === null ? '' : ` AND settled=${Number(filters.settled)}`);
  const count = count_where(state);
  const rows = sql
    .all<{ id: string }>(
      `SELECT id FROM ${ORDINARY_MANAGERS} WHERE ${state}${matching} ORDER BY ${archived ? 'archived_at DESC' : 'sidebar_position'},id LIMIT ? OFFSET ?`,
      [...values, page.limit, page.offset],
    )
    .map((row) => {
      const item = read_manager(sql, row.id).item;
      return {
        id: item.id,
        title: item.title,
        settled: item.settled,
        archived_at: item.archived_at,
        project_id: item.project_id,
        project: item.project_name,
        created_at: item.created_at,
        updated_at: item.updated_at,
        recap: item.recap,
        recap_preview: recap_preview(item.recap),
        recap_updated_at: item.recap_updated_at,
      };
    });
  const facts = pageFacts(count, rows.length, page);
  if (archived || filters.settled === true) return { managers: rows, page: facts };
  const not_shown: { settled?: number; archived?: number } = {};
  if (filters.settled === false)
    not_shown.settled = count_where('archived_at IS NULL AND settled=1');
  const hidden = count_where('archived_at IS NOT NULL');
  if (hidden) not_shown.archived = hidden;
  return {
    managers: rows,
    page: Object.keys(not_shown).length ? { ...facts, not_shown } : facts,
  };
}
export function read_manager_workspace(sql: ReadSql, id: string) {
  const result = {
    ...manager_detail(sql, id),
    ...manager_workspace_document(sql, id),
    tickets: manager_tickets(sql, id),
    conversation_history: manager_conversation_history(sql, id),
  };
  apply_work_attention(sql, result.tickets, [result]);
  return result;
}
function manager_tickets(sql: ReadSql, id: string): Record<string, unknown>[] {
  const blocked = blocked_ticket_ids(sql);
  return sql
    .all<
      {
        id: string;
        recap: string;
        stage: string;
        workflow_json: string | null;
        stage_reviewers: string;
        step_state: string | null;
        has_pending_proposal: number;
      } & Record<string, unknown>
    >(
      `SELECT t.id,t.title,t.recap,t.recap_updated_at,t.recap_stage_changed,t.project_id,
        t.manager_id,t.stage,t.is_backlogged,t.done_at,t.updated_at,t.conversation_id,
        t.pending_proposal IS NOT NULL AS has_pending_proposal,t.stage_reviewers,
        t.employee_backend,t.worker_type,a.state AS step_state,
        CASE WHEN t.stage!='done' THEN t.workflow_json END AS workflow_json
       FROM tickets t LEFT JOIN ticket_step_attempts a ON a.ticket_id=t.id AND a.state!='closed'
       WHERE t.manager_id=? ORDER BY t.done_at IS NOT NULL,t.done_at DESC,t.created_at,t.id`,
      [id],
    )
    .map((ticket) => {
      // Done has no gating field or stage ownership, so its workflow stays on disk.
      const workflow =
        ticket.workflow_json === null ? null : workflow_from_json(ticket.workflow_json);
      const stage = workflow && stage_definition(workflow, ticket.stage);
      const { stage_reviewers, ceiling_holder } = workflow
        ? review_plan(workflow, ticket.stage, JSON.parse(ticket.stage_reviewers))
        : { stage_reviewers: {}, ceiling_holder: OWNER };
      const has_pending_proposal = Boolean(ticket.has_pending_proposal);
      const has_live_blocker = blocked.has(ticket.id);
      return {
        id: ticket.id,
        title: ticket.title,
        recap: ticket.recap,
        recap_preview: recap_preview(ticket.recap),
        recap_updated_at: ticket.recap_updated_at,
        recap_stage_changed: Boolean(ticket.recap_stage_changed),
        project_id: ticket.project_id,
        manager_id: ticket.manager_id,
        stage: ticket.stage,
        is_backlogged: Boolean(ticket.is_backlogged),
        activity_at: ticket.done_at ?? ticket.updated_at,
        conversation_id: ticket.conversation_id,
        has_pending_proposal,
        stage_reviewers,
        ceiling_holder: { id: ceiling_holder.id, kind: ceiling_holder.kind },
        ticket_status: derive_ticket_status({
          has_pending_proposal,
          step_attempt_state: ticket.step_state,
          stage_ownership_mode: stage?.ownership_mode,
          has_live_blocker,
        }),
        gating_field: stage?.gating_field ?? null,
        blocked: has_live_blocker,
        employee_backend: ticket.employee_backend,
        worker_type: ticket.worker_type,
      };
    });
}
export function manager_workspace_document(sql: ReadSql, id: string) {
  const row = sql.get<{
    recap: string;
    recap_updated_at: number | null;
    recap_requested_at: number | null;
  }>(`SELECT recap,recap_updated_at,recap_requested_at FROM ${ORDINARY_MANAGERS} WHERE id=?`, [id]);
  if (!row) throw new PlannerError('not_found', 'manager not found', { id });
  const previous = previous_manager_id(sql, id);
  const machine_id = agent_machine_id(sql, { kind: 'manager', id });
  return {
    ...row,
    goal: GOAL_FOR_OLDER_APPS,
    id,
    ...(previous === null ? {} : { previous_manager_id: previous }),
    machine_id,
    cloud: cloud_view(sql, machine_id),
  };
}
