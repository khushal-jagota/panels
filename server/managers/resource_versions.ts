import { cloud_view } from '../cloud/view.ts';
import { CHIEF_ID, manager_agent_key } from './supervisors.ts';
import { admitCommand } from '../core/authority/intake.ts';
import { requestContext } from '../core/authority/identity.ts';
import type { FastifyRequest } from 'fastify';
import type { Clock } from '../core/clock.ts';
import { declared_client } from '../client_versions/identity.ts';
import { html_blocks_as_links } from '../ios_compatibility/page_html_blocks.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { manager_workspace_document } from './views.ts';
import { chosen_agent_machine_id } from '../machines/conversation_machine.ts';
import { read_page, page_readings_snapshot } from './pages.ts';
import { calendar_now } from '../pages/calendar.ts';
import { TestClock } from '../core/clock.ts';
import { current_manager_id } from './id_replacements.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { read_avatars } from './avatars.ts';
import { read_review_final_page, review_page_readings_snapshot } from './review_final_page.ts';
let clock: Clock;
export function configure_manager_resources(value: Clock): void {
  clock = value;
}
function revision(sql: ReadSql, kind: string, id: string): string {
  return String(
    sql.get<{ revision: number }>(
      'SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?',
      [kind, id],
    )?.revision ?? 0,
  );
}
export class ManagerDocumentResources implements ResourceProvider {
  capture(sql: ReadSql, request: FastifyRequest, key: string): ResourceSnapshot | null {
    const manager = (encoded: string) => {
      const item_id = current_manager_id(sql, decodeURIComponent(encoded));
      admitCommand(sql, requestContext(request, sql).principal, 'GET', key, { item_id }, {});
      return item_id;
    };
    if (key === '/api/managers/chief/page') {
      return {
        revision: String(read_page(sql, CHIEF_ID).page_revision),
        read: () =>
          html_blocks_as_links(
            declared_client(request.headers['x-regular-staff-client']),
            read_page(sql, CHIEF_ID),
          ),
      };
    }
    if (key === '/api/managers/chief/review-page')
      return content_snapshot(read_review_final_page(sql));
    const readings = /^\/api\/managers\/([^/?]+)\/(review-)?page\/readings(?:\?(.*))?$/.exec(key),
      query = new URLSearchParams(readings?.[3] ?? '');
    if (
      readings &&
      [...query.keys()].every((name) => ['part', 'ranges', 'chart_ranges'].includes(name))
    ) {
      const now = calendar_now(clock),
        calendar_iso = clock instanceof TestClock ? clock.isoformat() : undefined,
        part = {
          part: query.get('part') ?? undefined,
          ranges: query.get('ranges') ?? undefined,
          chart_ranges: query.get('chart_ranges') ?? undefined,
        };
      if (readings[2])
        return readings[1] === CHIEF_ID
          ? review_page_readings_snapshot(sql, now, calendar_iso, request.server.server, part)
          : null;
      return page_readings_snapshot(
        sql,
        readings[1] === CHIEF_ID ? CHIEF_ID : manager(readings[1]),
        now,
        calendar_iso,
        request.server.server,
        part,
      );
    }
    const match = /^\/api\/managers\/([^/?]+)\/workspace-content$/.exec(key);
    if (!match) return null;
    const id = manager(match[1]);
    const machine_id = chosen_agent_machine_id(sql, manager_agent_key(id));
    const cloud = machine_id === null ? null : cloud_view(sql, machine_id);
    return {
      revision:
        revision(sql, 'workspace-manager', id) +
        ':' +
        machine_id +
        (cloud === null ? '' : `:${JSON.stringify(cloud)}`),
      read: () => manager_workspace_document(sql, id),
    };
  }
}
export class AvatarResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key !== '/api/avatars') return null;
    return content_snapshot(read_avatars(sql));
  }
}
