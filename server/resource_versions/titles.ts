import { ORDINARY_MANAGERS } from '../managers/supervisors.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { current_manager_id } from '../managers/id_replacements.ts';
import { content_snapshot } from './content.ts';
import type { ResourceProvider, ResourceSnapshot } from './contracts.ts';
import type { FastifyRequest } from 'fastify';

/**
 * The title of one Ticket or one Manager, for a chat row that only names it.
 *
 * The list reads of Tickets and Managers give the same titles to every caller, so this read
 * asks for no more authority than they do.
 */
export class TitleResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    const match = /^\/api\/(tickets|managers)\/([^/?]+)\/title$/.exec(key);
    if (!match) return null;
    const id = decodeURIComponent(match[2]);
    const row =
      match[1] === 'tickets'
        ? sql.get<{ title: string }>('SELECT title FROM tickets WHERE id=?', [id])
        : sql.get<{ title: string }>(`SELECT title FROM ${ORDINARY_MANAGERS} WHERE id=?`, [
            current_manager_id(sql, id),
          ]);
    if (!row) throw new PlannerError('not_found', 'title not found', { id });
    return content_snapshot({ title: row.title });
  }
}
