import type { CalendarAccess, SharedWith } from '../../../shared/calendar.ts';
import type {
  CalendarChange,
  CalendarChanged,
  CalendarsAnswer,
  ServiceCalendar,
  Speak,
} from '../contracts.ts';
import {
  all,
  ask,
  failure,
  missing,
  row,
  text,
  unavailable,
  unclear,
  type Row,
} from './requests.ts';
import { reminders } from './fields.ts';

const roles = {
  nothing: 'none',
  busy_times: 'freeBusyReader',
  see: 'reader',
  change: 'writer',
  own: 'owner',
} as const;
function access(role: unknown): CalendarAccess {
  return (Object.keys(roles) as CalendarAccess[]).find((k) => roles[k] === role) ?? 'nothing';
}
const rules = (speak: Speak, calendarId: string) => all(speak, 'list_acl', { calendarId });
async function describe(speak: Speak, item: Row): Promise<ServiceCalendar> {
  const id = String(item.id);
  const rights = access(item.accessRole);
  let shared_with: SharedWith[] | null = null;
  if (rights === 'own') {
    try {
      shared_with = (await rules(speak, id)).flatMap((rule) => {
        const scope = row(rule.scope);
        const address = text(scope.value);
        return address &&
          (scope.type === 'user' || scope.type === 'group') &&
          address !== speak.own_address
          ? [{ contact_address: address, access: access(rule.role) }]
          : [];
      });
    } catch (error) {
      // A refused share list must not hide this calendar or the rest of the account.
      failure(error);
    }
  }
  const main = item.primary === true;
  const name = text(item.summaryOverride) ?? text(item.summary) ?? id;
  const calls = row(item.conferenceProperties).allowedConferenceSolutionTypes;
  const person = !main && id.includes('@') && !id.endsWith('.calendar.google.com');
  return {
    outside_id: id,
    name,
    time_zone: text(item.timeZone),
    main,
    holds: id.endsWith('#contacts@group.v.calendar.google.com')
      ? 'birthdays'
      : id.includes('#holiday@')
        ? 'holidays'
        : 'events',
    access: rights,
    followed: !main && rights !== 'own',
    of_person: person ? { contact_address: id, name, me: false } : null,
    colour_in_service: text(item.backgroundColor),
    usual_reminders: reminders(item.defaultReminders),
    makes_calls: Array.isArray(calls) && calls.includes('hangoutsMeet') ? 'Google Meet' : null,
    shared_with,
  };
}

export async function calendars(speak: Speak): Promise<CalendarsAnswer> {
  try {
    const calendars: ServiceCalendar[] = [];
    for (const entry of await all(speak, 'list_calendars', { showHidden: true })) {
      if (entry.id && !entry.deleted) calendars.push(await describe(speak, entry));
    }
    return { is: 'done', calendars };
  } catch (e) {
    return unavailable(e);
  }
}

export async function set_calendar(speak: Speak, change: CalendarChange): Promise<CalendarChanged> {
  let sent = false;
  try {
    const calendarId =
      change.is === 'follow' ? change.address : change.is === 'make' ? null : change.calendar_id;
    const write = async (tool: string, input: Row) => {
      const result = await ask(speak, tool, input, true);
      sent = true;
      return result;
    };
    let id = calendarId;
    switch (change.is) {
      case 'make':
        id = text((await write('create_calendar', { summary: change.name })).id);
        break;
      case 'follow':
        id = text((await write('add_calendar_to_list', { calendarId })).id) ?? id;
        break;
      case 'rename':
        await write('patch_calendar', { calendarId, calendar: { summary: change.name } });
        break;
      case 'delete':
      case 'stop_following':
        try {
          await write(change.is === 'delete' ? 'delete_calendar' : 'remove_calendar_from_list', {
            calendarId,
          });
        } catch (e) {
          if (!missing(e)) throw e;
        }
        return { is: 'done', calendar: null };
      case 'share': {
        const address = change.contact_address;
        const previous = (await rules(speak, change.calendar_id)).find(
          (rule) => text(row(rule.scope).value)?.toLowerCase() === address.toLowerCase(),
        );
        const role = roles[change.access];
        if (change.access === 'nothing') {
          if (previous) await write('delete_acl_rule', { calendarId, ruleId: previous.id });
        } else if (!previous)
          await write('create_acl_rule', {
            calendarId,
            rule: { role, scope: { type: 'user', value: address } },
          });
        else if (previous.role !== role)
          await write('patch_acl_rule', {
            calendarId,
            ruleId: previous.id,
            rule: { role, scope: previous.scope },
          });
        break;
      }
    }
    if (!id) return unclear;
    const entry = await ask(speak, 'get_calendar_list_entry', { calendarId: id });
    return { is: 'done', calendar: await describe(speak, entry) };
  } catch (e) {
    return sent ? unclear : failure(e);
  }
}

export function calendar_tools(change: CalendarChange): string[] {
  const read = ['get_calendar_list_entry', 'list_acl'];
  switch (change.is) {
    case 'make':
      return ['create_calendar', ...read];
    case 'follow':
      return ['add_calendar_to_list', ...read];
    case 'rename':
      return ['patch_calendar', ...read];
    case 'delete':
      return ['delete_calendar'];
    case 'stop_following':
      return ['remove_calendar_from_list'];
    case 'share':
      return [
        ...read,
        ...(change.access === 'nothing'
          ? ['delete_acl_rule']
          : ['create_acl_rule', 'patch_acl_rule']),
      ];
  }
}
