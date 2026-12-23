import type { FastifyRequest } from 'fastify';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { list_ticket_summaries_by_flags } from './views.ts';
import { apply_work_attention } from '../work_attention.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
/**
 * One page of a Chief's or Manager's Ticket list, as a Manager page asks for it: summaries
 * filtered by backlog or by the done stage. Any other list query is not a resource, so its
 * caller reads `GET /api/tickets` directly.
 */
export class TicketListResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    return ticket_list_snapshot(sql, key);
  }
}
export function ticket_list_snapshot(sql: ReadSql, key: string): ResourceSnapshot | null {
  if (!key.startsWith('/api/tickets?')) return null;
  const query = new URLSearchParams(key.slice('/api/tickets?'.length));
  const known = ['detail', 'limit', 'offset', 'is_backlogged', 'include_terminal', 'stage'];
  if (
    query.get('detail') !== 'summary' ||
    [...query.keys()].some(
      (name) =>
        ![...known, 'manager_kind', 'manager_id'].includes(name) || query.getAll(name).length > 1,
    )
  )
    return null;
  const number = (name: string, fallback: number) => {
    const raw = query.get(name);
    return raw === null ? fallback : /^[0-9]+$/.test(raw) ? Number(raw) : null;
  };
  const flag = (name: string) => {
    const raw = query.get(name);
    return raw === null ? null : raw === 'true' ? true : raw === 'false' ? false : undefined;
  };
  const limit = number('limit', DEFAULT_LIST_LIMIT),
    offset = number('offset', 0),
    is_backlogged = flag('is_backlogged'),
    include_terminal = flag('include_terminal'),
    stage = query.get('stage'),
    manager_kind = query.get('manager_kind'),
    manager_id = query.get('manager_id');
  if (
    limit === null ||
    offset === null ||
    is_backlogged === undefined ||
    include_terminal === undefined
  )
    return null;
  if (stage !== null && (stage !== 'done' || include_terminal !== true)) return null;
  if (manager_kind !== null && !['chief', 'manager'].includes(manager_kind)) return null;
  if (manager_kind === 'manager' && manager_id === null) return null;
  if (
    manager_id !== null &&
    (!manager_id ||
      manager_id !== manager_id.trim() ||
      (manager_kind === 'chief') !== (manager_id === 'chief'))
  )
    return null;
  const manager =
    manager_kind !== null || manager_id !== null
      ? {
          kind: (manager_kind ?? 'manager') as 'chief' | 'manager',
          id: manager_kind === 'chief' && manager_id === null ? 'chief' : manager_id!,
        }
      : null;
  const body = list_ticket_summaries_by_flags(
    sql,
    { limit, offset },
    {
      manager,
      ticket_statuses: [],
      excluded_ticket_statuses: [],
      is_backlogged,
      include_terminal: include_terminal ?? false,
      active: false,
      stages: stage === null ? [] : [stage],
      excluded_stages: [],
      worker_types: [],
      search: null,
    },
    null,
    manager_id,
  );
  apply_work_attention(sql, body.tickets);
  return content_snapshot(body);
}
