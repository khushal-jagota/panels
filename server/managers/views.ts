/** Coherent Manager documents and child Ticket reads. */
import { agent_machine_id } from '../machines/conversation_machine.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Manager } from './contracts.ts';
import { read_manager } from './data.ts';
import { previous_manager_id } from './id_replacements.ts';
import { page_json } from './pages.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { blocked_ticket_ids } from '../tickets/data/blocks.ts';
import { recap_preview } from '../tickets/logic/recap.ts';
import { gating_field } from '../tickets/logic/rules/stages.ts';
import { checkPage, pageFacts } from '../list_reads/logic/index.ts';
import type { ListPageRequest } from '../list_reads/contracts.ts';
export function manager_json(item: Manager): Record<string, unknown> {
  return {
    id: item.id,
    title: item.title,
    settled: item.settled,
    archived_at: item.archived_at,
    goal: item.goal,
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
/** Every Manager in use. The archived ones come only from a read that asks for them. */
export function list_managers(
  sql: ReadSql,
  project_id: string | null,
  archived = false,
): Record<string, unknown>[] {
  return sql
    .all<{ id: string }>(
      `SELECT id FROM managers WHERE archived_at IS ${archived ? 'NOT NULL' : 'NULL'}` +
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
      `SELECT count(*) AS count FROM managers WHERE ${state}${matching}`,
      values,
    )!.count;
  const state = archived
    ? 'archived_at IS NOT NULL'
    : 'archived_at IS NULL' +
      (filters.settled === null ? '' : ` AND settled=${Number(filters.settled)}`);
  const count = count_where(state);
  const rows = sql
    .all<{ id: string }>(
      `SELECT id FROM managers WHERE ${state}${matching} ORDER BY ${archived ? 'archived_at DESC' : 'sidebar_position'},id LIMIT ? OFFSET ?`,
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
  // Active Managers are the default read, so say how many others it leaves out.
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
export function manager_tickets(sql: ReadSql, id: string): Record<string, unknown>[] {
  const blocked = blocked_ticket_ids(sql);
  return sql
    .all<{ id: string; done_at: number | null }>(
      'SELECT id,done_at FROM tickets WHERE manager_id=? ORDER BY done_at IS NOT NULL,done_at DESC,created_at,id',
      [id],
    )
    .map((row) => {
      const ticket = read_ticket(sql, row.id);
      const field = gating_field(ticket.workflow, ticket.stage);
      return {
        id: ticket.id,
        title: ticket.title,
        recap: ticket.recap,
        recap_preview: recap_preview(ticket.recap),
        recap_updated_at: ticket.recap_updated_at,
        recap_stage_changed: ticket.recap_stage_changed,
        project_id: ticket.project_id,
        manager_id: ticket.manager_id,
        stage: ticket.stage,
        is_backlogged: ticket.is_backlogged,
        activity_at: row.done_at ?? ticket.updated_at,
        conversation_id: ticket.conversation_id,
        has_pending_proposal: ticket.pending_proposal !== null,
        stage_reviewers: ticket.stage_reviewers,
        ceiling_holder:
          ticket.ceiling_holder === null
            ? null
            : {
                id: ticket.ceiling_holder.id,
                kind: ticket.ceiling_holder.kind,
              },
        ticket_status: ticket.ticket_status,
        gating_field: field,
        blocked: blocked.has(ticket.id),
        employee_backend: ticket.employee_backend,
        worker_type: ticket.worker_type,
      };
    });
}
export function manager_workspace_document(sql: ReadSql, id: string) {
  const row = sql.get<{
    goal: string;
    recap: string;
    recap_updated_at: number | null;
    recap_requested_at: number | null;
  }>('SELECT goal,recap,recap_updated_at,recap_requested_at FROM managers WHERE id=?', [id]);
  if (!row) throw new PlannerError('not_found', 'manager not found', { id });
  const previous = previous_manager_id(sql, id);
  return {
    ...row,
    id,
    ...(previous === null ? {} : { previous_manager_id: previous }),
    machine_id: agent_machine_id(sql, { kind: 'manager', id }),
  };
}
