import type { BusyTimes, When } from '../../../shared/calendar.ts';
import type {
  BusyAnswer,
  BusyQuestion,
  ChangesAnswer,
  ChangesQuestion,
  FindAnswer,
  FindQuestion,
  Found,
  Speak,
  TheirDaysQuestion,
  TheirDaysAnswer,
} from '../contracts.ts';
import {
  Failure,
  all,
  ask,
  failure,
  id_for,
  later,
  missing,
  row,
  rows,
  text,
  unavailable,
  unclear,
  type Row,
} from './requests.ts';
import { found, instant, original, when } from './fields.ts';

export async function get(speak: Speak, calendarId: string, eventId: string) {
  try {
    return await ask(speak, 'get_event', { calendarId, eventId });
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

export async function locate(speak: Speak, question: FindQuestion): Promise<Row | null> {
  const calendarId = question.calendar_id;
  if ('made_with' in question) {
    const id = id_for(question.made_with);
    const made = await get(speak, calendarId, id);
    if (made) return made;
    // Imports keep their iCalendar UID, so Google assigns the event ID itself.
    const imports = await all(speak, 'list_events', {
      calendarId,
      privateExtendedProperty: ['regularStaffImport=' + id],
    });
    return (
      imports.find((one) => row(row(one.extendedProperties).private).regularStaffImport === id) ??
      null
    );
  }
  if (question.day === null) return get(speak, calendarId, question.event_id);
  try {
    const days = await all(speak, 'list_event_instances', {
      calendarId,
      eventId: question.event_id,
      originalStart: question.day,
      showDeleted: true,
    });
    return days.find((item) => original(item) === question.day) ?? null;
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

export async function convert(
  speak: Speak,
  calendarId: string,
  items: Row[],
  busy = false,
): Promise<Found[]> {
  const colours =
    !busy && items.some((i) => i.colorId) ? row((await ask(speak, 'get_colors')).event) : {};
  const visible = new Map(
    items.filter((i) => i.recurrence).map((i) => [i.id, i.status !== 'cancelled']),
  );
  const result: Found[] = [];
  for (const item of items) {
    const series = text(item.recurringEventId);
    if (series && !visible.has(series) && !busy) {
      const parent = await get(speak, calendarId, series);
      visible.set(series, !!parent && parent.status !== 'cancelled');
    }
    const alone = !!series && visible.get(series) === false;
    try {
      result.push(found(speak, calendarId, item, colours, alone, busy));
    } catch {
      result.push({
        is: 'unreadable',
        outside: {
          calendar_id: calendarId,
          event_id: series && !alone ? series : String(item.id),
          day: alone ? null : original(item),
        },
        why: 'Google returned event details that cannot be read.',
      });
    }
  }
  return result;
}

export async function find(speak: Speak, question: FindQuestion): Promise<FindAnswer> {
  try {
    const item = await locate(speak, question);
    if (!item || item.status === 'cancelled') return { is: 'no' };
    return { is: 'yes', now: (await convert(speak, question.calendar_id, [item]))[0]! };
  } catch (e) {
    const answer = failure(e);
    return answer.is === 'refused' ? unclear : answer;
  }
}

const limits = (dates: TheirDaysQuestion['dates']) => ({
  timeMin: dates.from + 'T00:00:00Z',
  timeMax: dates.until + 'T00:00:00Z',
});
export async function changed_since(
  speak: Speak,
  { calendar_id, access, what }: ChangesQuestion,
): Promise<ChangesAnswer> {
  if (access === 'nothing') return { is: 'refused', why: 'This account cannot see the calendar.' };
  const query: Row =
    what.is === 'next_part'
      ? JSON.parse(what.next)
      : what.is === 'dates'
        ? limits(what.dates)
        : what.is === 'since'
          ? { syncToken: what.mark }
          : {};
  try {
    const page = await ask(speak, 'list_events', {
      ...query,
      calendarId: calendar_id,
      singleEvents: false,
      showDeleted: true,
      showHiddenInvitations: true,
      maxResults: 2500,
    });
    const items = await convert(speak, calendar_id, rows(page.items), access === 'busy_times');
    if (page.nextPageToken)
      return {
        is: 'part',
        found: items,
        next: JSON.stringify({ ...query, pageToken: page.nextPageToken }),
      };
    if (!query.timeMin && !page.nextSyncToken) return later;
    return {
      is: 'complete',
      found: items,
      mark: query.timeMin ? null : { mark: String(page.nextSyncToken), dates: null },
    };
  } catch (e) {
    if (
      query.syncToken &&
      e instanceof Failure &&
      (e.status === 410 || /full (?:re)?sync|fullSyncRequired|syncToken expired/i.test(e.message))
    )
      return { is: 'mark_too_old' };
    const answer = failure(e);
    return answer.is === 'cannot_tell' ? later : answer;
  }
}

export async function busy(
  speak: Speak,
  { contact_addresses, range }: BusyQuestion,
): Promise<BusyAnswer> {
  const people = new Map<string, BusyTimes>();
  // Google expands at most 50 calendars in one request.
  for (let i = 0; i < contact_addresses.length; i += 50) {
    const contacts = contact_addresses.slice(i, i + 50);
    try {
      const result = await ask(speak, 'free_busy_query', {
        items: contacts.map((id) => ({ id })),
        timeMin: range.from,
        timeMax: range.until,
      });
      for (const address of contacts) {
        const calendar = row(row(result.calendars)[address]);
        const errors = rows(calendar.errors);
        if (errors.length || !Array.isArray(calendar.busy)) {
          people.set(
            address,
            errors.some((e) => ['notFound', 'forbidden'].includes(String(e.reason)))
              ? { is: 'cannot_see' }
              : { is: 'not_read' },
          );
        } else {
          const busy = rows(calendar.busy).flatMap((t) => {
            const from = instant(t.start),
              until = instant(t.end);
            return from && until && from < until ? [{ from, until }] : [];
          });
          people.set(
            address,
            busy.length === calendar.busy.length ? { is: 'seen', busy } : { is: 'not_read' },
          );
        }
      }
    } catch (error) {
      return unavailable(error);
    }
  }
  return { is: 'done', people };
}

export async function their_days(
  speak: Speak,
  question: TheirDaysQuestion,
): Promise<TheirDaysAnswer> {
  try {
    const days = new Map<string, When>();
    const items = await all(speak, 'list_event_instances', {
      calendarId: question.calendar_id,
      eventId: question.event_id,
      ...limits(question.dates),
      maxResults: 2500,
      showDeleted: true,
    });
    for (const item of items) {
      const start = original(item),
        time = when(item);
      if (start && time && item.status !== 'cancelled') days.set(start, time);
    }
    return { is: 'done', days };
  } catch (e) {
    return missing(e) ? { is: 'gone' } : unavailable(e);
  }
}
