import type { When, RuleLines } from '../../../shared/calendar.ts';
import { clocks, instant, local, plus } from './times.ts';
const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const codes = days.map((d) => d.slice(0, 2).toUpperCase());
const order = ['first', 'second', 'third', 'fourth', 'last'];
const ranks = ['1', '2', '3', '4', '-1'];
const frequencies: Record<string, string> = {
  daily: 'DAILY',
  weekly: 'WEEKLY',
  absoluteMonthly: 'MONTHLY',
  relativeMonthly: 'MONTHLY',
  absoluteYearly: 'YEARLY',
  relativeYearly: 'YEARLY',
};
export interface Recurrence {
  pattern: {
    type: string;
    interval: number;
    daysOfWeek?: string[];
    firstDayOfWeek?: string;
    index?: string;
    dayOfMonth?: number;
    month?: number;
  };
  range: {
    type: string;
    startDate: string;
    endDate?: string;
    numberOfOccurrences?: number;
    recurrenceTimeZone?: string;
  };
}
export function rule(r: Recurrence | null | undefined, when: When): RuleLines {
  if (!r) return [];
  const { pattern: p, range } = r;
  const freq = frequencies[p.type];
  if (!freq) throw Error('Unknown Outlook repeat rule.');
  const parts = ['FREQ=' + freq];
  if (p.interval !== 1) parts.push('INTERVAL=' + p.interval);
  if (freq === 'YEARLY') parts.push('BYMONTH=' + p.month);
  if (p.type.startsWith('absolute')) parts.push('BYMONTHDAY=' + p.dayOfMonth);
  if (p.daysOfWeek?.length) {
    const names = p.daysOfWeek.map((d) => codes[days.indexOf(d)]);
    const rank = ranks[order.indexOf(p.index ?? 'first')];
    if (freq === 'WEEKLY') {
      parts.push(
        'BYDAY=' + names.join(','),
        'WKST=' + codes[days.indexOf(p.firstDayOfWeek ?? 'sunday')],
      );
    } else if (names.length === 1) parts.push('BYDAY=' + rank + names[0]);
    else parts.push('BYDAY=' + names.join(','), 'BYSETPOS=' + rank);
  }
  if (range.type === 'numbered') parts.push('COUNT=' + range.numberOfOccurrences);
  if (range.type === 'endDate' && range.endDate) {
    const end =
      when.is === 'whole_days'
        ? range.endDate
        : instant(range.endDate + 'T23:59:59', clocks(when).start.timeZone);
    parts.push('UNTIL=' + end.replace(/[-:]/g, ''));
  }
  return ['RRULE:' + parts.join(';')];
}
function invalid(): never {
  throw Error('Outlook cannot keep this repeat rule.');
}
export function recurrence(lines: RuleLines, when: When): Recurrence | null {
  if (!lines.length) return null;
  if (lines.length !== 1 || !lines[0].startsWith('RRULE:')) invalid();
  const fields = new Map<string, string>();
  for (const item of lines[0].slice(6).split(';')) {
    const [key, value, extra] = item.split('=');
    if (!value || extra !== undefined || fields.has(key)) invalid();
    fields.set(key, value);
  }
  const take = (key: string) => {
    const v = fields.get(key);
    fields.delete(key);
    return v;
  };
  const number = (v: string, max = Number.MAX_SAFE_INTEGER) => {
    if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > max) invalid();
    return Number(v);
  };
  const { start } = clocks(when);
  const startDate = start.dateTime.slice(0, 10);
  const freq = take('FREQ');
  const pattern: Recurrence['pattern'] = {
    type: 'daily',
    interval: number(take('INTERVAL') ?? '1'),
  };
  const range: Recurrence['range'] = {
    type: 'noEnd',
    startDate,
    recurrenceTimeZone: start.timeZone,
  };
  const weekday = (d: string) => days[codes.indexOf(d)] ?? invalid();
  if (freq === 'WEEKLY') {
    pattern.type = 'weekly';
    pattern.daysOfWeek = take('BYDAY')?.split(',').map(weekday) ?? [
      days[new Date(startDate).getUTCDay()],
    ];
    pattern.firstDayOfWeek = weekday(take('WKST') ?? 'MO');
  } else if (freq === 'MONTHLY' || freq === 'YEARLY') {
    const by = take('BYDAY');
    pattern.type = (by ? 'relative' : 'absolute') + (freq === 'YEARLY' ? 'Yearly' : 'Monthly');
    if (freq === 'YEARLY') pattern.month = number(take('BYMONTH') ?? startDate.slice(5, 7), 12);
    if (by) {
      const m = /^(-?\d+)([A-Z]{2})$/.exec(by);
      pattern.daysOfWeek = m ? [weekday(m[2])] : by.split(',').map(weekday);
      pattern.index = order[ranks.indexOf(m?.[1] ?? take('BYSETPOS') ?? '')] ?? invalid();
    } else pattern.dayOfMonth = number(take('BYMONTHDAY') ?? startDate.slice(8), 31);
  } else if (freq !== 'DAILY') invalid();
  const count = take('COUNT'),
    until = take('UNTIL');
  if (count && until) invalid();
  if (count) {
    range.type = 'numbered';
    range.numberOfOccurrences = number(count);
  }
  if (until) {
    range.type = 'endDate';
    if (/^\d{8}$/.test(until)) range.endDate = plus(until, 0);
    else {
      const end = local(until, start.timeZone);
      range.endDate = plus(end.slice(0, 10), end.slice(11) < start.dateTime.slice(11) ? -1 : 0);
    }
  }
  if (fields.size) invalid();
  return { pattern, range };
}
