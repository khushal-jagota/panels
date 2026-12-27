import type { Principal } from '../core/contracts.ts';
import { OWNER } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { RunStatus } from '../measure_sources/contracts.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import type { ChartSchedule, ScheduleGroup } from './contracts.ts';
import { active, summary, type ScheduleRow } from './rows.ts';

type ChartRow = Pick<
  ChartSchedule,
  'name' | 'id' | 'local_time' | 'revision' | 'last_at' | 'ticket_title'
> & {
  manager: string;
  manager_id: string;
  enabled: number;
  status: RunStatus | null;
  readings: number;
  rows: number;
};
const result = (row: ChartRow) => {
  switch (row.status) {
    case 'pending':
      return 'Waiting';
    case 'running':
      return 'Collecting';
    case 'interrupted':
      return 'Collection interrupted';
    case 'failed':
      return 'Collection failed';
    case 'succeeded':
      return (
        [
          row.readings && (row.readings === 1 ? '1 reading' : row.readings + ' readings'),
          row.rows && (row.rows === 1 ? '1 row' : row.rows + ' rows'),
        ]
          .filter(Boolean)
          .join(', ') || 'No new readings'
      );
    default:
      return null;
  }
};

// Select only timing and outcome. Source code, keys and provider answers stay out of Settings.
function chart_schedules(sql: ReadSql, actor: Principal) {
  const who =
    actor.kind === 'owner'
      ? '1'
      : "s.responsible_kind=? AND COALESCE(s.responsible_manager_id,s.responsible_ticket_id,'chief')=?";
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const rows = sql.all<ChartRow>(
    `SELECT s.id,s.name,s.local_time,s.enabled,s.source_revision AS revision,
    t.title AS ticket_title, COALESCE(m.id,'chief') AS manager_id,COALESCE(m.title,?) AS manager,
    r.status, COALESCE(r.finished_at,r.started_at,r.created_at) AS last_at,
    r.observation_count AS readings, r.dataset_row_count AS rows
    FROM measure_sources s
    LEFT JOIN tickets t ON s.responsible_ticket_id=t.id
    LEFT JOIN managers m ON m.id=COALESCE(s.responsible_manager_id,t.manager_id)
    LEFT JOIN measure_source_runs r ON r.id=(
      SELECT id FROM measure_source_runs WHERE source_id=s.id AND trigger='scheduled'
      ORDER BY schedule_date DESC,schedule_time DESC LIMIT 1)
    WHERE s.local_time IS NOT NULL AND m.archived_at IS NULL AND (${who})
    ORDER BY m.sidebar_position,manager_id,s.name,s.id`,
    actor.kind === 'owner' ? [CHIEF_LABEL] : [CHIEF_LABEL, actor.kind, actor.id],
  );
  return rows.map(({ manager, manager_id, ...row }) => ({
    manager,
    manager_id,
    chart: {
      id: row.id,
      name: row.name,
      local_time: row.local_time,
      zone,
      on: !!row.enabled,
      revision: row.revision,
      last_at: row.last_at,
      result: result({ ...row, manager, manager_id }),
      failed: row.status === 'failed' || row.status === 'interrupted',
      ticket_title: row.ticket_title,
    } satisfies ChartSchedule,
  }));
}
export function list_schedules(sql: ReadSql, actor: Principal) {
  return sql
    .all<ScheduleRow>(
      'SELECT * FROM manager_schedules WHERE actor_kind=? AND actor_id=? ORDER BY name',
      [actor.kind, actor.id],
    )
    .map(summary);
}
export function settings(sql: ReadSql): ScheduleGroup[] {
  const rows = sql.all<
    ScheduleRow & { manager: string }
  >(`SELECT s.*,COALESCE(m.title,'${CHIEF_LABEL}') AS manager FROM manager_schedules s
 LEFT JOIN managers m ON s.actor_kind='manager' AND m.id=s.actor_id
 WHERE (${active}) AND (s.next_at IS NOT NULL OR s.paused_by IS NOT NULL OR s.result IN ('failed','skipped')) ORDER BY s.actor_kind,m.sidebar_position,s.actor_id,s.name`);
  const groups: ScheduleGroup[] = [];
  for (const row of rows) {
    if (groups.at(-1)?.manager_id !== row.actor_id)
      groups.push({ manager: row.manager, manager_id: row.actor_id, schedules: [] });
    groups.at(-1)!.schedules.push(summary(row));
  }
  const by_manager = new Map(groups.map((g) => [g.manager_id, g]));
  for (const { manager, manager_id, chart } of chart_schedules(sql, OWNER)) {
    let group = by_manager.get(manager_id);
    if (!group) {
      group = { manager, manager_id, schedules: [] };
      by_manager.set(manager_id, group);
      groups.push(group);
    }
    (group.charts ??= []).push(chart);
  }
  return groups;
}

export function read_schedules(
  sql: ReadSql,
  { actor, charts_only }: { actor: Principal; charts_only: boolean },
) {
  if (charts_only) return chart_schedules(sql, actor).map((row) => row.chart);
  if (actor.kind === 'owner') return settings(sql);
  if (actor.kind === 'manager' || actor.kind === 'chief') return list_schedules(sql, actor);
  return [];
}
