import type {
  ChangesQuestion,
  ChangesAnswer,
  Speak,
  Found,
  FindQuestion,
  FindAnswer,
  TheirDaysQuestion,
  TheirDaysAnswer,
  ServiceEvent,
  OutsideEvent,
} from '../contracts.ts';
import type { DayRange, When } from '../../../shared/calendar.ts';
import { all, ask, expand, Failure, later, refused, select, type Page, type Row } from './graph.ts';
import { event_of } from './events.ts';
import { original, plus } from './times.ts';
import { get_calendar, lookup } from './calendars.ts';

const dates = ({ from, until }: DayRange) => ({
  startDateTime: from + 'T00:00:00Z',
  endDateTime: until + 'T00:00:00Z',
});
const missing = (e: unknown) => e instanceof Failure && e.status === 404;
const event = (speak: Speak, eventId: string) =>
  ask<Row>(speak, 'get_event', { eventId, query: { $select: select, $expand: expand } });
type Series = Extract<Found, { is: 'series_with_days' }>;
type Complete = Series | Extract<Found, { is: 'event' }>;
async function full(speak: Speak, calendarId: string, id: string): Promise<Complete> {
  const row = await event(speak, id);
  const master = event_of(speak, calendarId, row);
  if (row.type !== 'seriesMaster' && !row.recurrence) return { is: 'event', event: master };
  // The exceptions list follows the series even when a day moved outside the requested dates.
  const detail = await ask<Row>(speak, 'get_event', {
    eventId: id,
    query: {
      $select: 'id,changeKey,cancelledOccurrences,exceptionOccurrences',
      $expand: 'exceptionOccurrences($select=id,originalStart)',
    },
  });
  if (detail.changeKey && row.changeKey !== detail.changeKey)
    throw new Failure(null, 'The series changed during the read.');
  const changed: ServiceEvent[] = [];
  for (const item of detail.exceptionOccurrences ?? []) {
    const day = await event(speak, item.id).catch((e) => {
      if (missing(e)) throw new Failure(null, 'A changed day disappeared while reading.');
      throw e;
    });
    changed.push(
      event_of(
        speak,
        calendarId,
        { ...day, originalStart: day.originalStart ?? item.originalStart },
        master,
      ),
    );
  }
  const deleted = (detail.cancelledOccurrences ?? []).map((occurrence) =>
    original(occurrence.slice(-10), master.when),
  );
  // A change to a single day must also invalidate an earlier replacement plan.
  const version = JSON.stringify([
    master.version,
    changed.map((d) => [d.outside.day, d.version]).sort(),
    [...deleted].sort(),
  ]);
  return { is: 'series_with_days', event: { ...master, version }, changed, deleted };
}
async function instances(speak: Speak, eventId: string, range: DayRange) {
  return all<Row>(speak, 'list_events', { eventId, query: { ...dates(range), $select: select } });
}
export async function one(speak: Speak, o: OutsideEvent): Promise<Complete | null> {
  let series: Complete;
  try {
    series = await full(speak, o.calendar_id, o.event_id);
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
  if (!o.day) return series;
  if (series.is !== 'series_with_days' || series.deleted.includes(o.day)) return null;
  const changed = series.changed.find((d) => d.outside.day === o.day);
  if (changed) return { is: 'event', event: changed };
  const date = o.day.slice(0, 10);
  const days = await instances(speak, o.event_id, { from: plus(date, -1), until: plus(date, 2) });
  const day = days.find(
    (d) => d.originalStart && original(d.originalStart, series.event.when) === o.day,
  );
  if (!day) return null;
  const row = await event(speak, day.id);
  return {
    is: 'event',
    event: event_of(
      speak,
      o.calendar_id,
      { ...row, originalStart: day.originalStart },
      series.event,
    ),
  };
}
export async function find(speak: Speak, q: FindQuestion): Promise<FindAnswer> {
  try {
    let outside: OutsideEvent;
    if ('made_with' in q) {
      const [made] = await all<Row>(speak, 'list_events', {
        calendarId: q.calendar_id,
        query: lookup(q.made_with),
      });
      if (!made) return { is: 'no' };
      outside = { calendar_id: q.calendar_id, event_id: made.id, day: null };
    } else outside = q;
    const now = await one(speak, outside);
    return now ? { is: 'yes', now } : { is: 'no' };
  } catch (e) {
    return e instanceof Failure && (e.status === 401 || e.status === 429 || e.code === 'signed_out')
      ? later(e)
      : { is: 'cannot_tell' };
  }
}
export async function their_days(speak: Speak, q: TheirDaysQuestion): Promise<TheirDaysAnswer> {
  try {
    const series = await full(speak, q.calendar_id, q.event_id);
    if (series.is !== 'series_with_days') return { is: 'gone' };
    const days = new Map<string, When>();
    function add(day: string, when: When) {
      if (day.slice(0, 10) >= q.dates.from && day.slice(0, 10) < q.dates.until) days.set(day, when);
    }
    for (const row of await instances(speak, q.event_id, q.dates)) {
      const d = event_of(speak, q.calendar_id, row, series.event);
      if (!row.isCancelled) add(d.outside.day!, d.when);
    }
    for (const change of series.changed) add(change.outside.day!, change.when);
    for (const day of series.deleted) days.delete(day);
    return { is: 'done', days };
  } catch (e) {
    return missing(e) ? { is: 'gone' } : later(e);
  }
}

interface Cursor {
  range: DayRange;
  delta: boolean;
  link?: string;
  size: number;
  partial: boolean;
  first?: boolean;
}
function window_around_today() {
  const today = new Date();
  const month = (n: number) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + n, 1))
      .toISOString()
      .slice(0, 10);
  return { from: month(-12), until: month(13) };
}
async function cursor(speak: Speak, q: ChangesQuestion): Promise<Cursor | null> {
  const what = q.what;
  if (what.is === 'next_part') return JSON.parse(what.next);
  if (what.is === 'dates') return { range: what.dates, delta: false, size: 500, partial: true };
  const range = window_around_today();
  if (what.is === 'since') {
    const old: Cursor = JSON.parse(what.mark);
    // The home reconciles missing rows only after a full read of a range.
    if (!old.delta || old.range.from !== range.from) return null;
    return old;
  }
  const calendar = await get_calendar(speak, q.calendar_id);
  return { range, delta: !!calendar.isDefaultCalendar, size: 500, partial: false, first: true };
}
async function page_of(speak: Speak, calendarId: string, c: Cursor): Promise<Page<Row>> {
  for (;;) {
    try {
      return await ask(speak, 'list_calendar_view', {
        calendarId,
        delta: c.delta,
        next: c.link,
        query: dates(c.range),
        size: c.size,
      });
    } catch (e) {
      if (
        !(
          e instanceof Failure &&
          (e.code === 'no_answer' ||
            [408, 504].includes(e.status ?? 0) ||
            /timed? ?out|timeout/i.test(e.message))
        ) ||
        c.size <= 50
      )
        throw e;
      c.size = Math.max(50, Math.floor(c.size / 2));
    }
  }
}
async function read_page(speak: Speak, calendar_id: string, rows: Row[]) {
  const found: Found[] = [];
  const now = Date.now();
  const distance = (r: Row) =>
    r.start ? Math.abs(Date.parse(r.start.dateTime.slice(0, 19) + 'Z') - now) : Infinity;
  const ids = new Set<string>();
  for (const row of rows.sort((a, b) => distance(a) - distance(b))) {
    const id = row.seriesMasterId ?? row.id;
    if (ids.has(id)) continue;
    ids.add(id);
    const outside = { calendar_id, event_id: id, day: null };
    try {
      // Delta pages can supply only IDs. An occurrence still belongs to the series.
      const fullEvent = await full(speak, calendar_id, id);
      const parent = (fullEvent.event.raw as Row).seriesMasterId;
      if (!parent) {
        found.push(fullEvent);
        continue;
      }
      if (ids.has(parent)) continue;
      try {
        found.push(await full(speak, calendar_id, parent));
        ids.add(parent);
      } catch (e) {
        if (missing(e) || (e instanceof Failure && e.status === 403)) found.push(fullEvent);
        else throw e;
      }
    } catch (e) {
      if (e instanceof Failure && (e.status === 401 || e.code === 'signed_out' || e.status === 429))
        throw e;
      if (missing(e) && row['@removed']) found.push({ is: 'deleted', outside });
      else if ((missing(e) || (e instanceof Failure && e.status === 403)) && row.seriesMasterId) {
        ids.delete(id);
        try {
          found.push(await full(speak, calendar_id, row.id));
        } catch {
          found.push({ is: 'unreadable', outside, why: 'Outlook did not return this day.' });
        }
      } else
        found.push({
          is: 'unreadable',
          outside,
          why: e instanceof Error ? e.message : 'Outlook did not return this event.',
        });
    }
  }
  return found;
}
export async function changed_since(speak: Speak, q: ChangesQuestion): Promise<ChangesAnswer> {
  try {
    const c = await cursor(speak, q);
    if (!c) return { is: 'mark_too_old' };
    if (c.first) {
      // Give the home the nearest dates before the longer baseline read.
      delete c.first;
      const today = new Date();
      const first: Cursor = {
        partial: true,
        delta: false,
        range: {
          from: today.toISOString().slice(0, 7) + '-01',
          until: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 2, 1))
            .toISOString()
            .slice(0, 10),
        },
        size: c.size,
      };
      const rows: Row[] = [];
      do {
        const page = await page_of(speak, q.calendar_id, first);
        rows.push(...page.value);
        first.link = page['@odata.nextLink'];
      } while (first.link);
      return {
        is: 'part',
        found: await read_page(speak, q.calendar_id, rows),
        next: JSON.stringify(c),
      };
    }
    const page = await page_of(speak, q.calendar_id, c);
    const found = await read_page(speak, q.calendar_id, page.value);
    c.link = page['@odata.nextLink'];
    if (c.link) return { is: 'part', found, next: JSON.stringify(c) };
    c.link = page['@odata.deltaLink'];
    if (c.delta && !c.link) return later(null);
    return {
      is: 'complete',
      found,
      mark: c.partial ? null : { mark: JSON.stringify(c), dates: c.range },
    };
  } catch (e) {
    if (
      e instanceof Failure &&
      (e.status === 410 || /SyncStateNotFound|InvalidDeltaToken|resyncRequired/i.test(e.message))
    )
      return { is: 'mark_too_old' };
    if (e instanceof Failure && e.status === 403) return refused(e.message);
    return later(e);
  }
}
