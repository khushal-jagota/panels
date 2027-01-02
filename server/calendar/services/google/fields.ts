import TurndownService from 'turndown';
import type {
  Answer,
  Call,
  Contact,
  EventKind,
  Guest,
  OriginalStart,
  Reminder,
  When,
} from '../../../shared/calendar.ts';
import type { Found, Speak } from '../contracts.ts';
import { row, rows, text, type Row } from './requests.ts';

const markdown = new TurndownService({ bulletListMarker: '-', emDelimiter: '*' });
export const answers = {
  waiting: 'needsAction',
  yes: 'accepted',
  maybe: 'tentative',
  no: 'declined',
};
export const modes = {
  none: 'declineNone',
  new: 'declineOnlyNewConflictingInvitations',
  all: 'declineAllConflictingInvitations',
};
const value_of = <K extends string>(choices: Record<K, string>, value: unknown, fallback: K): K =>
  (Object.keys(choices) as K[]).find((k) => choices[k] === value) ?? fallback;
export const reminders = (items: unknown): Reminder[] =>
  rows(items).flatMap((r) =>
    typeof r.minutes === 'number'
      ? [{ by_mail: r.method === 'email', minutes_before: r.minutes }]
      : [],
  );
export const instant = (value: unknown) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z')
    : null;
export function original(item: Row): OriginalStart | null {
  const time = row(item.originalStartTime);
  return text(time.date) ?? instant(time.dateTime);
}
export function when(item: Row): When | null {
  const start = row(item.start),
    end = row(item.end);
  const first = text(start.date),
    until = text(end.date);
  if (
    first &&
    until &&
    until > first &&
    instant(first)?.slice(0, 10) === first &&
    instant(until)?.slice(0, 10) === until
  )
    return { is: 'whole_days', first, until };
  const from = instant(start.dateTime),
    to = instant(end.dateTime);
  return from && to && to > from
    ? {
        is: 'times',
        start: { at: from, time_zone: text(start.timeZone) },
        end: { at: to, time_zone: text(end.timeZone) },
      }
    : null;
}
export function person(speak: Speak, one: Row): Contact {
  const contact_address = text(one.email);
  return {
    contact_address,
    name: text(one.displayName),
    me:
      one.self === true ||
      !!(contact_address && contact_address.toLowerCase() === speak.own_address?.toLowerCase()),
  };
}
export function complete(speak: Speak, item: Row) {
  return (
    !item.attendeesOmitted &&
    (item.guestsCanSeeOtherGuests !== false || person(speak, row(item.organizer)).me)
  );
}
function kind(item: Row): EventKind {
  switch (item.eventType) {
    case 'outOfOffice': {
      const data = row(item.outOfOfficeProperties);
      return {
        is: 'out_of_office',
        declines: value_of(modes, data.autoDeclineMode, 'none'),
        message: text(data.declineMessage) ?? '',
        since: null,
      };
    }
    case 'workingLocation': {
      const type = row(item.workingLocationProperties).type;
      return {
        is: 'working_location',
        place: type === 'homeOffice' ? 'home' : type === 'officeLocation' ? 'office' : 'other',
      };
    }
    case 'fromGmail':
      return { is: 'from_mail' };
    case 'birthday':
      return { is: 'birthday' };
    case 'focusTime':
      return { is: 'focus_time' };
    default:
      return { is: 'normal' };
  }
}
function call(item: Row): Call | null {
  const data = row(item.conferenceData);
  const entries = rows(data.entryPoints);
  const link =
    text(entries.find((e) => e.entryPointType === 'video')?.uri) ?? text(item.hangoutLink);
  const type = row(row(data.conferenceSolution).key).type;
  const phones = entries.flatMap((e) => {
    const number = text(e.label) ?? text(e.uri)?.replace(/^tel:/, '');
    return e.entryPointType === 'phone' && number
      ? [
          {
            number,
            code:
              text(e.pin) ??
              text(e.accessCode) ??
              text(e.meetingCode) ??
              text(e.passcode) ??
              text(e.password),
          },
        ]
      : [];
  });
  if (
    type === 'hangoutsMeet' ||
    link?.startsWith('https://meet.google.com/') ||
    row(data.createRequest).requestId
  )
    return { is: 'of_service', link, phones };
  return link ? { is: 'other', link, phones } : null;
}

export function found(
  speak: Speak,
  calendar_id: string,
  item: Row,
  colours: Row,
  alone = false,
  busy_only = false,
): Found {
  const day = original(item);
  const series = text(item.recurringEventId);
  const outside = {
    calendar_id,
    event_id: series && !alone ? series : String(item.id),
    day: series && !alone ? day : null,
  };
  if (series && !day)
    return {
      is: 'unreadable',
      outside: { ...outside, event_id: String(item.id) },
      why: 'Google did not give the original start.',
    };
  if (item.status === 'cancelled') return { is: 'deleted', outside };
  const time = when(item);
  if (!time || !item.id || !item.etag)
    return {
      is: 'unreadable',
      outside,
      why: 'Google did not give a valid event ID, time or version.',
    };
  const hidden = busy_only || (!item.summary && item.visibility === 'private' && !item.organizer);
  const fields: Row = hidden ? {} : item;
  const guests: Guest[] = rows(fields.attendees).map((g) => ({
    ...person(speak, g),
    answer: g.organizer ? 'yes' : value_of<Answer>(answers, g.responseStatus, 'waiting'),
    optional: g.optional === true,
    room: g.resource === true,
  }));
  const settings = row(fields.reminders);
  const notes = text(fields.description) ?? '';
  return {
    is: 'event',
    event: {
      outside,
      day_alone: alone ? day : null,
      shared_uid: text(fields.iCalUID),
      organizer: fields.organizer ? person(speak, row(fields.organizer)) : null,
      guest_list_complete: !hidden && complete(speak, item),
      cancelled: false,
      colour_in_service: text(row(colours[String(fields.colorId)]).background),
      details_hidden: hidden,
      made_at: instant(fields.created),
      changed_at: instant(fields.updated),
      version: String(item.etag),
      raw: hidden ? {} : item,
      title: text(fields.summary) ?? '',
      when: time,
      rule: Array.isArray(item.recurrence)
        ? item.recurrence.filter((line): line is string => typeof line === 'string')
        : [],
      place: text(fields.location) ?? '',
      notes: /<[a-z]|&(?:#?\w+);/i.test(notes) ? markdown.turndown(notes) : notes,
      call: call(fields),
      guests,
      guests_can: {
        change: fields.guestsCanModify === true,
        invite: fields.guestsCanInviteOthers !== false,
        see_guests: fields.guestsCanSeeOtherGuests !== false,
      },
      kind: kind(fields),
      reminders:
        settings.useDefault === false
          ? { are: 'own', reminders: reminders(settings.overrides) }
          : { are: 'usual' },
      busy: item.transparency !== 'transparent',
      visibility:
        item.visibility === 'private' || item.visibility === 'public' ? item.visibility : 'default',
      my_answer: guests.find((g) => g.me)?.answer ?? null,
    },
  };
}
