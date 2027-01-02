import type {
  CalendarChange,
  CalendarChanged,
  CalendarsAnswer,
  ServiceCalendar,
  Speak,
  BusyQuestion,
  BusyAnswer,
} from '../contracts.ts';
import type { BusyTimes, SharedWith } from '../../../shared/calendar.ts';
import {
  all,
  ask,
  Failure,
  failure,
  later,
  key_property,
  quote,
  refused,
  type Address,
  type Input,
} from './graph.ts';
import { contact, usual } from './events.ts';
import { clock, time, type Clock } from './times.ts';
interface CalendarRow {
  id: string;
  name: string;
  owner?: Address;
  isDefaultCalendar?: boolean;
  canEdit?: boolean;
  canShare?: boolean;
  hexColor?: string;
  allowedOnlineMeetingProviders?: string[];
}
interface Permission {
  id: string;
  emailAddress?: Address;
  role: string;
}
const permissions = (speak: Speak, calendarId: string) =>
  all<Permission>(speak, 'get_calendar', { calendarId, permissions: true });
const access = (role: string): SharedWith['access'] => {
  switch (role) {
    case 'none':
      return 'nothing';
    case 'freeBusyRead':
    case 'limitedRead':
      return 'busy_times';
    case 'write':
    case 'delegateWithoutPrivateEventAccess':
    case 'delegateWithPrivateEventAccess':
      return 'change';
    default:
      return 'see';
  }
};
export async function calendar(speak: Speak, c: CalendarRow): Promise<ServiceCalendar> {
  const owner = c.owner ? contact(c.owner, speak) : null;
  const own = owner?.me || c.isDefaultCalendar || c.canShare;
  let shared_with: SharedWith[] | null = null;
  if (own && c.canShare) {
    try {
      shared_with = (await permissions(speak, c.id)).flatMap((p) =>
        p.emailAddress?.address
          ? [{ contact_address: p.emailAddress.address, access: access(p.role) }]
          : [],
      );
    } catch (e) {
      if (!(e instanceof Failure && e.status === 403)) throw e;
    }
  }
  return {
    outside_id: c.id,
    name: c.name,
    main: !!c.isDefaultCalendar,
    time_zone: null,
    holds:
      c.name === 'Birthdays' ? 'birthdays' : c.name.endsWith('Holidays') ? 'holidays' : 'events',
    access: own ? 'own' : c.canEdit ? 'change' : 'see',
    followed: !own,
    of_person: own ? null : owner,
    colour_in_service: c.hexColor || null,
    usual_reminders: usual,
    makes_calls: c.allowedOnlineMeetingProviders?.includes('teamsForBusiness') ? 'Teams' : null,
    shared_with,
  };
}
export const get_calendar = (speak: Speak, calendarId: string) =>
  ask<CalendarRow>(speak, 'get_calendar', { calendarId });
export async function calendars(speak: Speak): Promise<CalendarsAnswer> {
  try {
    const result: ServiceCalendar[] = [];
    for (const c of await all<CalendarRow>(speak, 'list_calendars'))
      result.push(await calendar(speak, c));
    return { is: 'done', calendars: result };
  } catch (e) {
    return later(e);
  }
}
export const lookup = (key: string) => ({
  $filter:
    'singleValueExtendedProperties/Any(ep: ep/id eq ' +
    quote(key_property) +
    ' and ep/value eq ' +
    quote(key) +
    ')',
});
export function calendar_tools(c: CalendarChange) {
  switch (c.is) {
    case 'make':
      return ['list_calendars', 'create_calendar', 'get_calendar'];
    case 'rename':
      return ['patch_calendar', 'get_calendar'];
    case 'delete':
      return ['delete_calendar'];
    case 'share':
      return [
        'get_calendar',
        ...(c.access === 'nothing' ? ['delete_acl_rule'] : ['create_acl_rule', 'patch_acl_rule']),
      ];
    default:
      return [];
  }
}
export async function set_calendar(speak: Speak, c: CalendarChange): Promise<CalendarChanged> {
  let sent = false,
    committed = false;
  const write = async <T>(tool: string, input: Input) => {
    sent = true;
    const result = await ask<T>(speak, tool, input);
    committed = true;
    return result;
  };
  const done = async (row: CalendarRow): Promise<CalendarChanged> => ({
    is: 'done',
    calendar: await calendar(speak, row),
  });
  try {
    if (c.is === 'make') {
      const [found] = await all<CalendarRow>(speak, 'list_calendars', { query: lookup(c.key) });
      if (found) return await done(found);
      return await done(
        await write('create_calendar', {
          body: {
            name: c.name,
            singleValueExtendedProperties: [{ id: key_property, value: c.key }],
          },
        }),
      );
    }
    if (c.is === 'follow' || c.is === 'stop_following')
      return refused('Outlook cannot change calendar subscriptions here.');
    const calendarId = c.calendar_id;
    if (c.is === 'delete') {
      await write('delete_calendar', { calendarId });
      return { is: 'done', calendar: null };
    }
    if (c.is === 'rename') await write('patch_calendar', { calendarId, body: { name: c.name } });
    if (c.is === 'share') {
      if (c.access === 'own') return refused('Outlook cannot transfer ownership.');
      const match = (await permissions(speak, calendarId)).find(
        (p) => p.emailAddress?.address?.toLowerCase() === c.contact_address.toLowerCase(),
      );
      const role = { nothing: 'none', busy_times: 'freeBusyRead', see: 'read', change: 'write' }[
        c.access
      ];
      if (role === 'none') {
        if (match) await write('delete_acl_rule', { calendarId, permissionId: match.id });
      } else if (!match)
        await write('create_acl_rule', {
          calendarId,
          body: { emailAddress: { address: c.contact_address }, role },
        });
      else if (match.role !== role)
        await write('patch_acl_rule', { calendarId, permissionId: match.id, body: { role } });
    }
    return await done(await get_calendar(speak, calendarId));
  } catch (e) {
    return committed ? { is: 'cannot_tell' } : failure(e, sent);
  }
}
interface Schedule {
  scheduleId: string;
  error?: unknown;
  scheduleItems?: { status: string; start: Clock; end: Clock }[];
}
export async function busy(speak: Speak, q: BusyQuestion): Promise<BusyAnswer> {
  const people = new Map<string, BusyTimes>();
  const start = Date.parse(q.range.from),
    end = Date.parse(q.range.until);
  for (const address of q.contact_addresses) people.set(address, { is: 'seen', busy: [] });
  // Graph accepts at most 20 people and less than 62 days per call.
  const span = 61 * 86400000;
  for (let i = 0; i < q.contact_addresses.length; i += 20) {
    const schedules = q.contact_addresses.slice(i, i + 20);
    for (let t = start; t < end; t += span) {
      try {
        const { value } = await ask<{ value: Schedule[] }>(speak, 'get_schedule', {
          body: {
            schedules,
            startTime: clock(new Date(t).toISOString()),
            endTime: clock(new Date(Math.min(end, t + span)).toISOString()),
          },
        });
        for (const address of schedules) {
          const row = value.find((s) => s.scheduleId.toLowerCase() === address.toLowerCase());
          const known = people.get(address)!;
          if (!row || row.error) people.set(address, { is: 'cannot_see' });
          else if (known.is === 'seen')
            people.set(address, {
              is: 'seen',
              busy: [
                ...known.busy,
                ...(row.scheduleItems ?? [])
                  .filter((s) => !['free', 'workingElsewhere'].includes(s.status))
                  .map((s) => ({ from: time(s.start), until: time(s.end) })),
              ],
            });
        }
      } catch (e) {
        if (!(e instanceof Failure && [400, 403].includes(e.status ?? 0))) return later(e);
        for (const address of schedules) people.set(address, { is: 'cannot_see' });
      }
    }
  }
  return { is: 'done', people };
}
