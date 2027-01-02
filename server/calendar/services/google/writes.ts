import { randomUUID } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import {
  MOST_REMINDERS,
  type Guest,
  type FieldsInService,
  type When,
} from '../../../shared/calendar.ts';
import type { Found, Sent, Speak, Step } from '../contracts.ts';
import { answers, complete, modes, person } from './fields.ts';
import { convert, get, locate } from './events.ts';
import {
  Failure,
  ask,
  failure,
  id_for,
  missing,
  refused,
  row,
  rows,
  stop,
  text,
  unclear,
  type Row,
} from './requests.ts';

const markdown = new MarkdownIt({ breaks: true });
const address = (g: Guest) => g.contact_address?.toLowerCase();
function attendee(g: Guest) {
  if (!g.contact_address) stop('A guest needs an email address.');
  return {
    email: g.contact_address,
    optional: g.optional,
    resource: g.room,
    responseStatus: answers[g.answer],
  };
}
function changed_guests(
  speak: Speak,
  item: Row,
  before: readonly Guest[],
  after: readonly Guest[],
) {
  if (!complete(speak, item))
    stop('Google hid part of the guest list. This account cannot change it.');
  if (
    item.guestsCanInviteOthers === false &&
    !person(speak, row(item.organizer)).me &&
    !item.guestsCanModify
  )
    stop('The organizer does not allow guests to invite other people.');
  const old = new Map(before.map((g) => [address(g), g]));
  const wanted = new Map(after.map((g) => [address(g), g]));
  const current = rows(item.attendees);
  const known = new Set(current.map((g) => text(g.email)?.toLowerCase()));
  const kept = current.flatMap((g) => {
    const email = text(g.email)?.toLowerCase();
    const previous = old.get(email);
    if (!previous || !email) return [g];
    const next = wanted.get(email);
    if (!next) return [];
    return [next.optional === previous.optional ? g : { ...g, optional: next.optional }];
  });
  const added = after.filter((g) => !old.has(address(g)) && !known.has(address(g)));
  return [...kept, ...added.map(attendee)];
}

function times(when: When, clear: boolean) {
  if (when.is === 'whole_days') {
    const date = (date: string) => (clear ? { date, dateTime: null, timeZone: null } : { date });
    return { start: date(when.first), end: date(when.until) };
  }
  const time = ({ at, time_zone }: typeof when.start) => ({
    dateTime: at,
    ...(clear ? { date: null } : {}),
    ...(time_zone ? { timeZone: time_zone } : {}),
  });
  return { start: time(when.start), end: time(when.end) };
}

type Fields = Partial<FieldsInService>;
function encode(speak: Speak, fields: Fields, current?: Row, before: Fields = {}): Row {
  const body: Row = {};
  if (fields.title !== undefined) body.summary = fields.title;
  if (fields.notes !== undefined) body.description = markdown.render(fields.notes).trim();
  if (fields.place !== undefined) body.location = fields.place;
  if (fields.when)
    Object.assign(body, times(fields.when, !!current && before.when?.is !== fields.when.is));
  if (fields.rule) body.recurrence = fields.rule;
  if (fields.guests)
    body.attendees = current
      ? changed_guests(speak, current, before.guests ?? [], fields.guests)
      : fields.guests.map(attendee);
  if (fields.guests_can) {
    const g = fields.guests_can,
      old = before.guests_can;
    if (g.change !== old?.change) body.guestsCanModify = g.change;
    if (g.invite !== old?.invite) body.guestsCanInviteOthers = g.invite;
    if (g.see_guests !== old?.see_guests) body.guestsCanSeeOtherGuests = g.see_guests;
  }
  if (fields.call?.is === 'of_service' && fields.call.link === null)
    body.conferenceData = {
      createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } },
    };
  else if (
    fields.call !== undefined &&
    fields.call?.is !== 'of_service' &&
    current &&
    row(row(row(current.conferenceData).conferenceSolution).key).type === 'hangoutsMeet'
  )
    body.conferenceData = null;
  if (fields.busy !== undefined) body.transparency = fields.busy ? 'opaque' : 'transparent';
  if (fields.visibility) body.visibility = fields.visibility;
  if (fields.reminders) {
    const own = fields.reminders.are === 'own' ? fields.reminders.reminders : null;
    if (
      own &&
      (own.length > MOST_REMINDERS ||
        own.some(
          (r) =>
            !Number.isInteger(r.minutes_before) || r.minutes_before < 0 || r.minutes_before > 40320,
        ))
    )
      stop('Google accepts up to five reminders from the start to four weeks before it.');
    body.reminders = own
      ? {
          useDefault: false,
          overrides: own.map((r) => ({
            method: r.by_mail ? 'email' : 'popup',
            minutes: r.minutes_before,
          })),
        }
      : { useDefault: true };
  }
  if (current && fields.kind && fields.kind.is !== before.kind?.is)
    stop('Google cannot change the kind of an event. Make a new event.');
  if (!current && fields.kind && fields.kind.is !== 'normal' && fields.kind.is !== 'out_of_office')
    stop('Google cannot make this kind of event here.');
  if (fields.kind?.is === 'out_of_office' || current?.eventType === 'outOfOffice') {
    if (
      fields.when?.is === 'whole_days' ||
      fields.guests?.length ||
      fields.call ||
      fields.notes ||
      fields.busy === false
    )
      stop('Out of office needs a busy time with no guests, call or notes.');
    if (!current) {
      body.eventType = 'outOfOffice';
      body.transparency = 'opaque';
      delete body.attendees;
      delete body.description;
      delete body.guestsCanModify;
      delete body.guestsCanInviteOthers;
      delete body.guestsCanSeeOtherGuests;
    }
    if (fields.kind?.is === 'out_of_office')
      body.outOfOfficeProperties = {
        autoDeclineMode: modes[fields.kind.declines],
        declineMessage: fields.kind.message,
      };
  }
  return body;
}

type New = Extract<Step, { is: 'make' | 'import' }>;
async function read_after(
  speak: Speak,
  calendarId: string,
  item: Row | null,
): Promise<Found | null> {
  if (!item?.id) return null;
  try {
    return (await convert(speak, calendarId, [item]))[0] ?? null;
  } catch {
    return null;
  }
}

async function make(speak: Speak, step: New): Promise<Sent> {
  const calendarId = step.calendar_id;
  const id = id_for(step.key);
  const previous =
    step.is === 'import'
      ? await locate(speak, { calendar_id: calendarId, made_with: step.key })
      : await get(speak, calendarId, id);
  if (previous) return { is: 'done', now: await read_after(speak, calendarId, previous) };
  if (step.is === 'import' && step.fields.kind.is !== 'normal')
    return refused('Google can import only normal events.');
  if (
    step.fields.kind.is === 'out_of_office' &&
    !(await ask(speak, 'get_calendar_list_entry', { calendarId })).primary
  )
    return refused('Out of office needs the main calendar.');
  const event = encode(speak, step.fields);
  if (step.is === 'import') {
    event.iCalUID = step.shared_uid;
    event.extendedProperties = { private: { regularStaffImport: id } };
    delete event.conferenceData;
  } else event.id = id;
  let created: Row;
  try {
    created =
      step.is === 'import'
        ? await ask(speak, 'import_event', { calendarId, event }, true)
        : await ask(speak, 'create_event', { calendarId, event, sendUpdates: 'all' }, true);
  } catch (e) {
    if (!(e instanceof Failure) || e.status !== 409 || step.is === 'import') throw e;
    return {
      is: 'done',
      now: await read_after(speak, calendarId, await get(speak, calendarId, id).catch(() => null)),
    };
  }
  return saved(speak, calendarId, created, event);
}

async function saved(speak: Speak, calendarId: string, item: Row, event: Row): Promise<Sent> {
  if (
    event.conferenceData &&
    item.id &&
    !item.hangoutLink &&
    !rows(row(item.conferenceData).entryPoints).some((e) => e.entryPointType === 'video')
  ) {
    const confirmed = await get(speak, calendarId, String(item.id)).catch(() => null);
    if (!confirmed) return { is: 'done', now: null };
    item = confirmed;
  }
  return { is: 'done', now: await read_after(speak, calendarId, item) };
}

async function edit(speak: Speak, step: Exclude<Step, New>): Promise<Sent> {
  const { outside } = step;
  const calendarId = outside.calendar_id;
  const current = await locate(speak, outside);
  if ((!current || current.status === 'cancelled') && step.is === 'change' && step.version)
    return { is: 'changed_since', now: { is: 'deleted', outside } };
  if (!current || current.status === 'cancelled')
    return step.is === 'delete'
      ? { is: 'done', now: { is: 'deleted', outside } }
      : refused('This event is no longer there.');
  const eventId = text(current.id);
  if (!eventId) return unclear;
  const version = 'version' in step ? step.version : null;
  const conflict = async (item: Row | null): Promise<Sent> => ({
    is: 'changed_since',
    now: await read_after(speak, calendarId, item),
  });
  if (version && current.etag !== version) return conflict(current);
  const input: Row = { calendarId, eventId, sendUpdates: 'all' };
  if (version) input.ifMatch = version;
  let event: Row = {};
  if (step.is === 'move') {
    if (current.eventType && current.eventType !== 'default')
      return refused('Google moves only normal events.');
    input.destinationCalendarId = step.to_calendar_id;
  } else if (step.is === 'answer') {
    const own = rows(current.attendees).find((a) => person(speak, a).me);
    if (!own?.email) return refused('This account is not a guest.');
    event = {
      attendeesOmitted: true,
      attendees: [
        {
          email: own.email,
          responseStatus: answers[step.answer],
          ...(step.message === null ? {} : { comment: step.message }),
        },
      ],
    };
    input.event = event;
  } else if (step.is === 'change') {
    event = encode(speak, step.after, current, step.before);
    if (step.after.guests && current.etag) input.ifMatch = current.etag;
    if (!Object.keys(event).length)
      return { is: 'done', now: await read_after(speak, calendarId, current) };
    input.event = event;
  }
  const tool =
    step.is === 'delete' ? 'delete_event' : step.is === 'move' ? 'move_event' : 'patch_event';
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await ask(speak, tool, input, true);
      if (step.is === 'delete') return { is: 'done', now: { is: 'deleted', outside } };
      return saved(speak, step.is === 'move' ? step.to_calendar_id : calendarId, answer, event);
    } catch (error) {
      if (step.is === 'delete' && missing(error))
        return { is: 'done', now: { is: 'deleted', outside } };
      if (!(error instanceof Failure) || error.status !== 412) throw error;
      if (input.ifMatch) return conflict(await get(speak, calendarId, eventId).catch(() => null));
      if (attempt > 0) throw error;
    }
  }
}

export async function send(speak: Speak, step: Step): Promise<Sent> {
  try {
    return await (step.is === 'make' || step.is === 'import'
      ? make(speak, step)
      : edit(speak, step));
  } catch (e) {
    return failure(e);
  }
}

export function tools_for_step(step: Step): string[] {
  const tools = ['get_event', 'get_colors'];
  if ('outside' in step && step.outside.day !== null) tools.push('list_event_instances');
  switch (step.is) {
    case 'make':
      return [
        ...tools,
        'list_events',
        'create_event',
        ...(step.fields.kind.is === 'out_of_office' ? ['get_calendar_list_entry'] : []),
      ];
    case 'import':
      return [...tools, 'list_events', 'import_event'];
    case 'delete':
      return [...tools, 'delete_event'];
    case 'move':
      return [...tools, 'move_event'];
    default:
      return [...tools, 'patch_event'];
  }
}
