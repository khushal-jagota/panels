/** The answer of `GET /api/tickets`, from one read. It runs on a reader thread, so it is a plain
 * function: every fact comes from the database or from the request, and none from memory. */
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadDetail } from '../list_reads/contracts.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
import { checkPage, rejectParameters, requireFullForOne } from '../list_reads/logic/index.ts';
import { resolveProject } from '../projects/data/index.ts';
import { apply_work_attention } from '../work_attention.ts';
import { TICKET_LIST_SCOPES, TICKET_NEEDS } from './contracts.ts';
import type { TicketListFilters, TicketListScope, TicketNeed } from './contracts.ts';
import { parse_manager } from './logic/principals.ts';
import {
  list_ticket_summaries,
  list_ticket_summaries_by_flags,
  list_tickets,
  page_ticket_summaries,
  ticket_detail,
  type Json,
} from './views.ts';

/** The checked query of one request. Null means that the request did not name it. */
export interface TicketListRequest {
  level: ReadDetail;
  id: string | null;
  machine_id: string | null;
  scope: string | null;
  needs: string[] | null;
  stage: string[] | null;
  exclude_stage: string[] | null;
  ticket_status: string[] | null;
  exclude_ticket_status: string[] | null;
  worker_type: string[] | null;
  search: string | null;
  project: string | null;
  project_id: string | null;
  manager_id: string | null;
  manager_kind: string | null;
  is_backlogged: boolean | null;
  include_terminal: boolean;
  unblocked: boolean;
  active: boolean;
  limit: number | undefined;
  offset: number | undefined;
  /** The server's clock, in Unix seconds. */
  now: number;
  /** Who asks. Only a read of one Ticket needs it. */
  reader: Principal | null;
}
export function read_ticket_list(sql: ReadSql, request: TicketListRequest): Json {
  const {
    level,
    id,
    machine_id,
    scope,
    needs,
    stage,
    exclude_stage,
    ticket_status,
    exclude_ticket_status,
    worker_type,
    search,
    project,
    project_id,
    manager_id,
    manager_kind,
    is_backlogged,
    include_terminal,
    unblocked,
    active,
    limit,
    offset,
    now,
    reader,
  } = request;
  const page = { limit: limit ?? DEFAULT_LIST_LIMIT, offset: offset ?? 0 };
  const given = {
    machine_id,
    unblocked: unblocked || null,
    scope,
    needs,
    stage,
    exclude_stage,
    ticket_status,
    exclude_ticket_status,
    is_backlogged,
    include_terminal: include_terminal || null,
    active: active || null,
    worker_type,
    search,
    project,
    project_id,
    manager_id,
    manager_kind,
    limit,
    offset,
  };
  if (id !== null) {
    requireFullForOne(level);
    rejectParameters('id', given);
    const one = ticket_detail(sql, id, now, reader!);
    apply_work_attention(sql, [one]);
    return one;
  }
  const resolved = resolveProject(sql, project_id, project);
  if (level === 'full') {
    rejectParameters('detail=full', {
      ...given,
      stage: null,
      project: null,
      project_id: null,
      manager_id: null,
    });
    if (stage !== null && stage.length > 1)
      throw new PlannerError('validation', 'detail=full takes at most one stage', {
        stages: stage,
      });
    const rows = list_tickets(sql, now, stage?.[0] ?? null, resolved?.id ?? null, manager_id);
    apply_work_attention(sql, rows);
    return { tickets: rows };
  }
  const by_need = scope !== null || needs !== null || machine_id !== null || unblocked;
  if (!by_need && active && (is_backlogged === true || include_terminal))
    throw new PlannerError('validation', 'active excludes backlogged and terminal Tickets');
  const manager =
    manager_kind !== null || manager_id !== null
      ? parse_manager({
          kind: manager_kind ?? 'manager',
          id: manager_kind === 'chief' && manager_id === null ? 'chief' : manager_id,
        })
      : null;
  // Every workflow ends in `done`: `validate_workflow` refuses any other last stage.
  const requested_terminal = stage?.includes('done') ? ['done'] : [];
  if (!by_need) {
    // Two callers cannot change with this server: the installed iPhone app and older
    // `panels` CLIs, such as the one a Mac machine runs from its own release. They send the
    // flag parameters, never scope or needs, so this read keeps its old behaviour exactly.
    if (requested_terminal.length && !include_terminal)
      throw new PlannerError('validation', 'terminal stages require include_terminal', {
        stages: requested_terminal,
      });
    for (const [name, values] of [
      ['ticket_status', ticket_status],
      ['exclude_ticket_status', exclude_ticket_status],
    ] as const)
      for (const value of values ?? [])
        if (!['empty', 'blocked', 'agent_owned', 'awaiting_approval', 'errored'].includes(value))
          throw new PlannerError('validation', `invalid ${name}`, { [name]: value });
    const result = list_ticket_summaries_by_flags(
      sql,
      page,
      {
        manager,
        ticket_statuses: ticket_status ?? [],
        excluded_ticket_statuses: exclude_ticket_status ?? [],
        is_backlogged,
        include_terminal,
        active,
        stages: stage ?? [],
        excluded_stages: exclude_stage ?? [],
        worker_types: worker_type ?? [],
        search,
      },
      resolved?.id ?? null,
      manager_id,
    );
    apply_work_attention(sql, result.tickets);
    return result;
  }
  rejectParameters('scope or needs', {
    ticket_status,
    exclude_ticket_status,
    is_backlogged,
    include_terminal: include_terminal || null,
    active: active || null,
  });
  if (scope !== null && !(TICKET_LIST_SCOPES as readonly string[]).includes(scope))
    throw new PlannerError('validation', 'invalid scope', {
      scope,
      allowed: TICKET_LIST_SCOPES,
    });
  for (const value of needs ?? [])
    if (!(TICKET_NEEDS as readonly string[]).includes(value))
      throw new PlannerError('validation', 'invalid needs', {
        needs: value,
        allowed: TICKET_NEEDS,
      });
  const filters: TicketListFilters = {
    machine_id,
    unblocked,
    manager,
    scope: (scope ?? 'live') as TicketListScope,
    needs: [...new Set(needs ?? [])] as TicketNeed[],
    stages: stage ?? [],
    excluded_stages: exclude_stage ?? [],
    worker_types: worker_type ?? [],
    search,
  };
  if (requested_terminal.length && !['done', 'all'].includes(filters.scope))
    throw new PlannerError('validation', 'terminal stages require scope done or all', {
      stages: requested_terminal,
    });
  checkPage(page);
  const { matches, not_shown } = list_ticket_summaries(
    sql,
    filters,
    resolved?.id ?? null,
    manager_id,
  );
  // A live need reads its conversation, so need filtering and ordering precede the page.
  apply_work_attention(
    sql,
    matches.filter((match) => match.row.needs === undefined).map((match) => match.row),
  );
  const result = page_ticket_summaries(matches, filters.needs, page);
  apply_work_attention(
    sql,
    result.tickets.filter((row) => !('conversation_signal' in row)),
  );
  return {
    tickets: result.tickets,
    page: not_shown ? { ...result.page, not_shown } : result.page,
  };
}
