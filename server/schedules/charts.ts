import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { set_schedule } from '../measure_sources/actions.ts';
import type { RunStatus } from '../measure_sources/contracts.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import type { ChartSchedule } from './contracts.ts';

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
export function chart_schedules(sql: ReadSql, actor: Principal) {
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
export function control_chart(
  tx: TransactionSql,
  actor: Principal,
  id: string,
  body: Record<string, unknown>,
  now: number,
) {
  const row = tx.get<{
    responsible_kind: string;
    responsible_id: string;
    enabled: number;
    local_time: string;
  }>(
    "SELECT responsible_kind,COALESCE(responsible_manager_id,responsible_ticket_id,'chief') AS responsible_id,enabled,local_time FROM measure_sources WHERE id=? AND local_time IS NOT NULL",
    [id],
  );
  if (
    !row ||
    (actor.kind !== 'owner' &&
      (row.responsible_kind !== actor.kind || row.responsible_id !== actor.id))
  )
    throw new PlannerError('not_found', 'Chart schedule not found.');
  const times = body.times ?? [row.local_time];
  if (
    'every_minutes' in body ||
    !Array.isArray(times) ||
    times.length !== 1 ||
    typeof times[0] !== 'string' ||
    typeof body.revision !== 'number'
  )
    throw new PlannerError('validation', 'Supply the current chart revision and one daily time.');
  set_schedule(
    tx,
    id,
    {
      enabled: typeof body.on === 'boolean' ? body.on : !!row.enabled,
      local_time: times[0],
      expected_revision: body.revision,
    },
    { principal: actor, now },
  );
  tx.run('UPDATE measure_sources SET schedule_from=? WHERE id=?', [now, id]);
}
