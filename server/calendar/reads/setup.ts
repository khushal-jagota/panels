import { FIRST_PERSON } from '../../core/authority/person.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type {
  Account,
  AccountState,
  Allowed,
  Calendar,
  Cannot,
  DayRange,
  ServiceName,
  SetupAnswer,
} from '../../shared/calendar.ts';
import type { Asker } from '../../shared/identity.ts';
import {
  account_colour,
  account_on,
  calendars_of,
  choices_of,
  connected_calendars,
  person_who_looks,
  seen_calendars,
  service_facts,
} from '../data/accounts.ts';
import type { AccountRow, CalendarRow, SeenCalendar } from '../data/accounts.ts';
import { can_reach, SERVICE_NAMES } from '../logic/rights.ts';

/** The accounts and calendars with their state, and what this person chose for each. */
export function read_setup(sql: ReadSql, viewer: Asker): SetupAnswer {
  const person_id = person_who_looks(sql, viewer);
  const left_out = new Map(
    sql
      .all<{ calendar_id: string; count: number }>(
        'SELECT calendar_id, count(*) AS count FROM calendar_left_out GROUP BY calendar_id',
      )
      .map(({ calendar_id, count }) => [calendar_id, count]),
  );
  return {
    accounts: connected_calendars(sql).map(({ account_id, service, name, state }): Account => {
      const row = account_on(sql, account_id);
      return {
        id: account_id,
        person: { kind: 'person', id: row?.person_id ?? person_id ?? FIRST_PERSON.id },
        ...service_facts(service),
        name: name ?? SERVICE_NAMES[service_facts(service).service],
        state: !row
          ? { is: 'off' }
          : state !== 'active'
            ? { is: 'signed_out' }
            : account_state(row, calendars_of(sql, account_id)),
        colour: account_colour(sql, person_id, account_id),
      };
    }),
    calendars: seen_calendars(sql, person_id).map((one): Calendar => ({
      ...one.fields,
      id: one.calendar_id,
      account_id: one.account_id,
      state:
        one.not_synced_since === null
          ? { is: 'ready' }
          : { is: 'not_synced', since: one.not_synced_since, why: one.not_synced_why! },
      events_left_out: left_out.get(one.calendar_id) ?? 0,
      rights: calendar_rights(one),
      ...{ colour: one.colour, usual_colour: one.usual_colour },
      ...{ shown: one.shown, counts_as_my_time: one.counts_as_my_time },
    })),
    choices: choices_of(sql, person_id),
  };
}
/** A calendar that fails by itself says so at its own line, and does not hold the import open. */
export const still_imports = ({ complete, fields, not_synced_since }: CalendarRow): boolean =>
  !complete && not_synced_since === null && can_reach(fields.access, 'busy_times');
function account_state(row: AccountRow, calendars: readonly CalendarRow[]): AccountState {
  if (row.not_reached_since !== null) return { is: 'not_reached', since: row.not_reached_since };
  const reading = calendars.filter(still_imports);
  if (!row.calendars_read) return { is: 'first_import', read: null };
  if (!reading.length) return { is: 'ready' };
  return { is: 'first_import', read: read_in_all(reading) };
}
function read_in_all(calendars: readonly CalendarRow[]): DayRange | null {
  if (calendars.some(({ read_from, read_until }) => !read_from || !read_until)) return null;
  return {
    from: calendars
      .map(({ read_from }) => read_from!)
      .sort()
      .at(-1)!,
    until: calendars.map(({ read_until }) => read_until!).sort()[0]!,
  };
}
function calendar_rights({ service, cannot, fields }: SeenCalendar): Calendar['rights'] {
  const no = (why: string): Allowed => ({ is: 'not_allowed', why });
  const can = (what: Cannot, words: string): Allowed =>
    fields.access !== 'own'
      ? no('Only the owner can change this calendar')
      : cannot.includes(what)
        ? no(`${SERVICE_NAMES[service]} cannot ${words}`)
        : { is: 'allowed' };
  return {
    rename: can('rename_calendars', 'rename a calendar'),
    share: can('share_calendars', 'share a calendar'),
    delete: fields.main
      ? no('This is the main calendar of the account')
      : can('delete_calendars', 'delete a calendar'),
  };
}
