import { has_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { set_schedule } from '../measure_sources/actions.ts';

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
    (!has_user_rights(actor) &&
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
