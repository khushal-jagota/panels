/** The words of a script row. The web page and the command line show the same ones. */
import { cadence, when } from '../../schedules/logic/display.ts';
import type { ServiceReads, WatchSummary } from '../contracts.ts';

const AGENT = { chief: 'The Boss', manager: 'the Manager', ticket: 'the Worker' } as const;
const start = (text: string) => text[0]!.toUpperCase() + text.slice(1);

export function moment(at: number, now: number, zone: string): string {
  const text = when(at, zone, 'date');
  const [day, time] = text.split(' at ');
  return when(now, zone, 'date').startsWith(day + ' at ') ? time! : text;
}
export function every(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes % 1440 === 0) return minutes === 1440 ? 'every day' : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'every hour' : `every ${minutes / 60} hours`;
  return minutes === 1 ? 'every minute' : `every ${minutes} minutes`;
}
function news_text(row: WatchSummary, time: string): string {
  const agent = AGENT[row.owner];
  if (row.news === 'ticket') return `Started a Worker ${time}.`;
  if (row.news === 'held') return `Told ${agent} ${time}, because the last Worker is still open.`;
  return `Woke ${agent} ${time}.`;
}
export function describe(row: WatchSummary, now: number, zone: string): string {
  const at = (time: number) => {
    const text = moment(time, now, zone);
    return text.includes(' at ') ? text : 'at ' + text;
  };
  const timing = row.timing;
  const frequency = !timing
    ? every(row.every_seconds)
    : ('once' in timing.repeat ? timing.repeat.once + ' at ' + timing.times[0] : cadence(timing)) +
      ', ' +
      timing.zone;
  const parts = [start([...row.services, frequency].join(', ')) + '.'];
  if (row.completed_at != null) parts.push('Done.');
  else if (!row.on) {
    if (row.off_by === null) parts.push('Not on yet.');
    else
      parts.push(
        `Off since ${moment(row.off_at!, now, zone)}, by ${row.off_by === 'owner' ? 'you' : AGENT[row.off_by === 'chief' ? 'chief' : row.owner]}.`,
      );
  }
  if (row.on && row.waits_until !== null && row.waits_until > now)
    parts.push(
      `Waits until ${moment(row.waits_until, now, zone)}, because the service asked for it.`,
    );
  if (row.broken)
    parts.push(
      row.last_good_at === null
        ? 'No good look yet.'
        : `Last good look ${moment(row.last_good_at, now, zone)}.`,
    );
  else if (row.last_good_at === null) {
    if (row.on) parts.push('First look comes soon.');
  } else if (row.news_at !== row.last_good_at)
    parts.push(`Last look ${moment(row.last_good_at, now, zone)}, nothing new.`);
  if (row.news_at !== null) parts.push(news_text(row, at(row.news_at)));
  return parts.join(' ');
}
export function describe_fault(row: WatchSummary, now: number, zone: string): string | null {
  if (!row.broken) return null;
  const { since, reason, told_at } = row.broken;
  return (
    `Broken since ${moment(since, now, zone)}. ${reason}` +
    (told_at === null
      ? ''
      : ` ${start(AGENT[row.owner])} was told at ${moment(told_at, now, zone).replace(' at ', ', ')}.`)
  );
}
export function describe_usage(
  row: Pick<WatchSummary, 'usage'> & { last_at?: number | null },
): string | null {
  const usage = row.usage;
  if (!usage) return row.last_at == null ? null : 'Price unknown';
  if (!usage.calls) return 'No model call · 0¢';
  const cents = usage.cost_usd === null ? null : usage.cost_usd * 100;
  const price =
    cents === null
      ? 'Price unknown'
      : cents > 0 && cents < 0.001
        ? '<0.001¢'
        : '~' + Number(cents.toFixed(3)) + '¢';
  return [
    usage.calls === 1 ? '1 call' : usage.calls + ' calls',
    usage.models.join(', '),
    usage.account ?? 'Home account',
    price,
  ]
    .filter(Boolean)
    .join(' · ');
}
export function describe_reads({ per_minute, per_hour }: ServiceReads): string {
  return `At most ${per_minute} a minute, ${per_hour} an hour`;
}
