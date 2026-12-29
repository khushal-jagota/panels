import type { Timing, ScheduleSummary } from '../contracts.ts';

export function cadence(t: Timing) {
  const list = new Intl.ListFormat('en-GB');
  if ('once' in t.repeat) return 'Once';
  const days =
    'weekly' in t.repeat
      ? list.format(t.repeat.weekly.map((d) => d[0]!.toUpperCase() + d.slice(1) + 's'))
      : 'Daily';
  return days + ' at ' + list.format(t.times);
}
export function when(at: number, zone: string, style: 'weekday' | 'date' | 'year' = 'weekday') {
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
    ...(style === 'year' ? { year: 'numeric' } : style === 'weekday' ? { weekday: 'short' } : {}),
  }).format(at * 1000);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at * 1000);
  return date + ' at ' + time;
}
export function schedule_status(row: ScheduleSummary, now: number) {
  if (!row.paused && row.next_at === null) return 'No further runs.';
  if (row.manager_state) {
    const action = row.manager_state === 'archived' ? 'Restore' : 'Unsettle';
    const reason = `The Manager is ${row.manager_state}.`;
    if (row.next_at !== null && row.next_at <= now && 'once' in row.timing.repeat)
      return (
        reason +
        ' This one-time run will be skipped. ' +
        action +
        ' the Manager and choose a new time.'
      );
    return (row.paused ? 'Off. ' : '') + reason + ' ' + action + ' it to resume schedules.';
  }
  if (row.paused) return 'Off.';
  return row.next_at !== null && row.next_at <= now ? 'Due.' : null;
}

export function outcome(row: ScheduleSummary) {
  if (!row.result) return '';
  return {
    created: 'Worker created',
    sent: 'Note sent',
    skipped: 'Skipped. ' + row.reason,
    failed: 'Failed. ' + row.reason,
  }[row.result];
}
