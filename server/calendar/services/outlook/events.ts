import type { ServiceEvent, Speak } from '../contracts.ts';
import type {
  Answer,
  Contact,
  OutOfOffice,
  Reminder,
  Reminders,
  FieldsInService,
  Guest,
} from '../../../shared/calendar.ts';
import { prop, type Address, type Row, type Input, type Property } from './graph.ts';
import { read_when, original, utc, clocks } from './times.ts';
import { html, notes } from './notes.ts';
import { rule, recurrence } from './rules.ts';

export const usual = [{ minutes_before: 15, by_mail: false }];
export function contact(address: Address | undefined, speak: Speak): Contact {
  return {
    name: address?.name ?? null,
    contact_address: address?.address ?? null,
    me: !!address?.address && address.address.toLowerCase() === speak.own_address?.toLowerCase(),
  };
}
function answer(response?: string): Answer {
  switch (response) {
    case 'organizer':
    case 'accepted':
      return 'yes';
    case 'tentativelyAccepted':
      return 'maybe';
    case 'declined':
      return 'no';
    default:
      return 'waiting';
  }
}
function hidden(row: Row, name: string): unknown {
  const p = row.singleValueExtendedProperties?.find((p) => p.id === prop(name));
  if (!p) return null;
  try {
    return JSON.parse(p.value);
  } catch {
    return null;
  }
}
function kind(row: Row): FieldsInService['kind'] {
  if (row.showAs !== 'oof') return { is: 'normal' };
  const saved = hidden(row, 'WhileAway') as OutOfOffice | null;
  if (
    saved?.is === 'out_of_office' &&
    ['none', 'new', 'all'].includes(saved.declines) &&
    typeof saved.message === 'string' &&
    (saved.since === null || typeof saved.since === 'string')
  )
    return saved;
  return { is: 'out_of_office', declines: 'none', message: '', since: null };
}
function reminders(row: Row): Reminders {
  const other = hidden(row, 'Reminders');
  const list: Reminder[] = Array.isArray(other)
    ? other
        .filter((r) => Number.isFinite(r?.minutes_before) && typeof r.by_mail === 'boolean')
        .slice(0, 4)
    : [];
  if (row.isReminderOn && row.reminderMinutesBeforeStart != null)
    list.unshift({ minutes_before: row.reminderMinutesBeforeStart, by_mail: false });
  return { are: 'own', reminders: list };
}
// An imported GlobalObjectId stores the original UID after vCal-Uid and a four-byte version.
function uid(value?: string) {
  if (!value) return null;
  if (!/^040000008200e00074c5b7101a82e008[\da-f]+$/i.test(value)) return value;
  const data = Buffer.from(value, 'hex');
  if (data.toString('ascii', 40, 48) === 'vCal-Uid')
    return data.toString('utf8', 52).replace(/\0+$/, '') || value;
  data.fill(0, 16, 20);
  return data.toString('hex').toUpperCase();
}
export function etag(row: Row) {
  const version = row['@odata.etag'] ?? (row.changeKey ? 'W/"' + row.changeKey + '"' : null);
  if (!version || !row.id) throw Error('Outlook omitted the event version or ID.');
  return version;
}
export function event_of(
  speak: Speak,
  calendar_id: string,
  row: Row,
  master?: ServiceEvent,
): ServiceEvent {
  const when = read_when(row);
  const organizer = row.organizer ? contact(row.organizer.emailAddress, speak) : null;
  const mine = row.isOrganizer ?? organizer?.me;
  const guests: Guest[] = (row.attendees ?? []).map((a) => {
    const who = contact(a.emailAddress, speak);
    const isOrganizer =
      who.contact_address &&
      who.contact_address.toLowerCase() === organizer?.contact_address?.toLowerCase();
    return {
      ...who,
      answer: isOrganizer ? 'yes' : answer(a.status?.response),
      optional: a.type === 'optional',
      room: a.type === 'resource',
    };
  });
  const online = row.onlineMeeting;
  const link = online?.joinUrl ?? row.onlineMeetingUrl ?? null;
  const has_call = !!(row.isOnlineMeeting || link);
  const day = row.originalStart ? original(row.originalStart, master?.when ?? when) : null;
  if (master && !day) throw Error('Outlook omitted the original start of a changed day.');
  const version = etag(row);
  return {
    outside: {
      calendar_id,
      event_id: master?.outside.event_id ?? row.id,
      day: master ? day : null,
    },
    day_alone: master ? null : day,
    shared_uid: master?.shared_uid ?? uid(row.iCalUId),
    organizer,
    guest_list_complete: !row.hideAttendees || !!mine,
    cancelled: !!row.isCancelled,
    colour_in_service: null,
    details_hidden: row.sensitivity === 'private' && !mine && !row.body?.content,
    made_at: row.createdDateTime ? utc(row.createdDateTime) : null,
    changed_at: row.lastModifiedDateTime ? utc(row.lastModifiedDateTime) : null,
    version,
    raw: row,
    title: row.subject ?? '',
    when,
    rule: rule(row.recurrence, when),
    place: row.location?.displayName ?? '',
    notes: notes(row.body, has_call).words,
    call: has_call
      ? {
          is: 'of_service',
          link,
          phones: [online?.tollNumber, ...(online?.tollFreeNumbers ?? [])]
            .filter((n): n is string => !!n)
            .map((number) => ({ number, code: online?.conferenceId ?? null })),
        }
      : null,
    guests,
    guests_can: { change: false, invite: false, see_guests: !row.hideAttendees },
    kind: kind(row),
    reminders: reminders(row),
    busy: row.showAs !== 'free' && row.showAs !== 'workingElsewhere',
    visibility:
      row.sensitivity === 'private' || row.sensitivity === 'confidential' ? 'private' : 'default',
    my_answer: mine ? null : answer(row.responseStatus?.response),
  };
}
export function fields(
  f: Partial<FieldsInService>,
  current?: ServiceEvent,
  properties: Property[] = [],
) {
  const row = current?.raw as Row | undefined;
  const data: Input = {};
  if (f.title !== undefined) data.subject = f.title;
  if (f.place !== undefined) data.location = { displayName: f.place };
  if (f.when) Object.assign(data, clocks(f.when));
  if (f.rule) data.recurrence = recurrence(f.rule, f.when ?? current!.when);
  else if (f.when && row?.recurrence)
    data.recurrence = {
      pattern: row.recurrence.pattern,
      range: {
        ...row.recurrence.range,
        startDate: clocks(f.when).start.dateTime.slice(0, 10),
        recurrenceTimeZone: clocks(f.when).start.timeZone,
      },
    };
  if (f.visibility) data.sensitivity = f.visibility === 'private' ? 'private' : 'normal';
  if (f.busy !== undefined || f.kind) {
    const k = f.kind ?? current?.kind;
    data.showAs = k?.is === 'out_of_office' ? 'oof' : (f.busy ?? current?.busy) ? 'busy' : 'free';
    if (f.kind?.is === 'out_of_office')
      properties.push({ id: prop('WhileAway'), value: JSON.stringify(k) });
    else if (f.kind && current?.kind.is === 'out_of_office')
      properties.push({ id: prop('WhileAway'), value: 'null' });
  }
  if (f.reminders) {
    const list =
      f.reminders.are === 'usual'
        ? usual
        : [...f.reminders.reminders].sort((a, b) => a.minutes_before - b.minutes_before);
    data.isReminderOn = !!list.length;
    if (list.length) data.reminderMinutesBeforeStart = list[0].minutes_before;
    properties.push({ id: prop('Reminders'), value: JSON.stringify(list.slice(1)) });
  }
  if (f.guests_can) {
    if (f.guests_can.change || f.guests_can.invite)
      throw Error('Outlook cannot let guests edit or invite others.');
    data.hideAttendees = !f.guests_can.see_guests;
  }
  if (f.guests) {
    if (current && !current.guest_list_complete) throw Error('Outlook hid part of the guest list.');
    data.attendees = f.guests.map((g) => {
      if (!g.contact_address) throw Error('A guest needs an address.');
      const old = row?.attendees?.find(
        (a) => a.emailAddress.address?.toLowerCase() === g.contact_address!.toLowerCase(),
      );
      return {
        ...old,
        emailAddress: old?.emailAddress ?? {
          address: g.contact_address,
          name: g.name ?? g.contact_address,
        },
        type: g.room ? 'resource' : g.optional ? 'optional' : 'required',
      };
    });
  }
  if (
    f.call !== undefined &&
    current?.call?.is === 'of_service' &&
    (f.call?.is !== 'of_service' || f.call.link !== current.call.link)
  )
    throw Error('Replace the meeting to remove or change its Teams link.');
  if (f.call?.is === 'of_service' && current?.call?.is !== 'of_service') {
    data.isOnlineMeeting = true;
    data.onlineMeetingProvider = 'teamsForBusiness';
  }
  if (f.notes !== undefined)
    data.body = html(f.notes, notes(row?.body, current?.call?.is === 'of_service').block);
  if (properties.length) data.singleValueExtendedProperties = properties;
  return data;
}
