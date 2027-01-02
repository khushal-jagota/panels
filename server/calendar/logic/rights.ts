/**
 * What a person can do with an event, and why not. It counts for the account that holds this copy:
 * to be the organizer with another account does not help.
 */
import type {
  Allowed,
  CalendarAccess,
  Cannot,
  Contact,
  EventKind,
  EventRights,
  Guest,
  GuestsCan,
  ServiceName,
} from '../../shared/calendar.ts';
import { CALENDAR_ACCESS } from '../../shared/calendar.ts';

export interface RightsFacts {
  readonly service: ServiceName;
  readonly cannot: readonly Cannot[];
  readonly access: CalendarAccess;
  readonly cancelled: boolean;
  readonly organizer: Contact | null;
  readonly guests: readonly Guest[];
  readonly guests_can: GuestsCan;
  readonly kind: EventKind;
}
const YES: Allowed = { is: 'allowed' };
const no = (why: string): Allowed => ({ is: 'not_allowed', why });
export const SERVICE_NAMES = {
  google: 'Google',
  outlook: 'Outlook',
  regular_staff: 'Regular Staff',
};
export const can_reach = (access: CalendarAccess, least: CalendarAccess): boolean =>
  CALENDAR_ACCESS.indexOf(access) >= CALENDAR_ACCESS.indexOf(least);
export const other_guests = (guests: readonly Guest[]): readonly Guest[] =>
  guests.filter(({ me, room }) => !me && !room);

export function rights_of(event: RightsFacts): EventRights {
  const all = (allowed: Allowed): EventRights => ({
    change_details: allowed,
    change_own_fields: allowed,
    invite: allowed,
    remove_guests: allowed,
    set_what_guests_can: allowed,
    answer: allowed,
    move_to_calendar: allowed,
    delete: allowed,
    act_as_organizer: allowed,
  });
  const { service, access, organizer, guests, guests_can } = event;
  const cannot = new Set(event.cannot);
  if (service === 'regular_staff') return all(no('This comes from Regular Staff'));
  if (event.cancelled) return all(no('The organizer cancelled this event'));
  if (!can_reach(access, 'change')) return all(no('You can only see this calendar'));
  if (organizer === null || organizer.me)
    return {
      ...all(YES),
      answer: other_guests(guests).length ? YES : no('Nobody else is invited'),
      move_to_calendar: cannot.has('move_events')
        ? no(`${SERVICE_NAMES[service]} cannot move an event to another calendar`)
        : event.kind.is === 'normal'
          ? YES
          : no('Only a normal event can move to another calendar'),
      set_what_guests_can: cannot.has('let_guests_change')
        ? no(`${SERVICE_NAMES[service]} does not have this`)
        : YES,
    };
  const name = organizer.name ?? organizer.contact_address ?? 'the organizer';
  const only = no(`Only ${name} can change this`);
  const only_answers = no('In Outlook a guest can only answer');
  const is_outlook = service === 'outlook';
  const invites = guests_can.invite && !cannot.has('let_guests_invite');
  return {
    ...all(only),
    change_own_fields: is_outlook ? only_answers : YES,
    change_details: guests_can.change && !cannot.has('let_guests_change') ? YES : only,
    invite: !guests_can.see_guests
      ? no('You cannot see the guests, so you cannot add one')
      : invites
        ? YES
        : no(`Only ${name} can add guests`),
    answer: guests.some(({ me }) => me) ? YES : no('You are not invited'),
    delete: is_outlook ? only_answers : YES,
  };
}
