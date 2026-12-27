import type { ScheduleDetails, ScheduleSummary } from './contracts.ts';

export const active = "s.actor_kind='chief' OR m.settled=0";
export interface ScheduleRow extends Omit<ScheduleSummary, 'kind' | 'timing'> {
  id: string;
  paused_by: 'owner' | 'agent' | null;
  actor_kind: 'manager' | 'chief';
  actor_id: string;
  timing: string;
  note: string | null;
  ticket: string | null;
  last_ticket_id: string | null;
}

export function summary(r: ScheduleRow): ScheduleSummary {
  return {
    id: r.id,
    paused: r.paused_by !== null,
    name: r.name,
    kind: r.note === null ? 'ticket' : 'wake',
    timing: JSON.parse(r.timing),
    next_at: r.paused_by ? null : r.next_at,
    last_at: r.last_at,
    result: r.result,
    reason: r.reason,
  };
}
export function details(row: ScheduleRow): ScheduleDetails {
  return {
    ...summary(row),
    note: row.note,
    ticket: row.ticket === null ? null : JSON.parse(row.ticket),
  };
}
