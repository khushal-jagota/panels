/** The accounts that are on, their calendars, and what each person chose. */
import { connected_accounts } from '../../connections/connected.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  Calendar,
  CalendarChoices,
  CalendarFields,
  Cannot,
  Colour,
  ServiceName,
  TimeZone,
  DayRange,
} from '../../shared/calendar.ts';
import type { Asker } from '../../shared/identity.ts';
import { can_reach } from '../logic/rights.ts';
import { known_zone } from '../logic/times.ts';
import { calendar_services } from '../services/index.ts';

export interface AccountRow {
  readonly account_id: string;
  readonly person_id: string;
  /** The name that Connections uses. */
  readonly service: string;
  readonly outside_person: string;
  /** Another one after each time that somebody turned it on, so a late answer finds its account gone. */
  readonly turned_on: string;
  readonly calendars_read: number;
  readonly import_act: string | null;
  readonly import_number: number;
  readonly not_reached_since: string | null;
}
export interface CalendarRow {
  readonly calendar_id: string;
  readonly account_id: string;
  readonly outside_id: string;
  readonly position: number;
  readonly fields: CalendarFields;
  readonly usual_colour: Colour;
  readonly mark: string | null;
  /** Everything was read once. */
  readonly complete: boolean;
  /** The dates that the readings follow. Null in a complete calendar means all dates. */
  readonly read_from: string | null;
  readonly read_until: string | null;
  /** Other dates, which the home read because somebody looked there. */
  readonly read_once: readonly DayRange[];
  readonly not_synced_since: string | null;
  readonly not_synced_why: string | null;
  readonly compared_at: number | null;
}
type StoredCalendar = Omit<CalendarRow, 'fields' | 'complete' | 'read_once'> & {
  readonly fields: string;
  readonly read_once: string;
  readonly complete: number;
};
const calendar_row = (row: StoredCalendar): CalendarRow => ({
  ...row,
  fields: JSON.parse(row.fields) as CalendarFields,
  complete: row.complete === 1,
  read_once: JSON.parse(row.read_once) as DayRange[],
});

export const accounts_on = (sql: ReadSql): AccountRow[] =>
  sql.all<AccountRow>('SELECT * FROM calendar_accounts ORDER BY rowid');
export const account_on = (sql: ReadSql, account_id: string): AccountRow | undefined =>
  sql.get<AccountRow>('SELECT * FROM calendar_accounts WHERE account_id=?', [account_id]);
export const calendars_of = (sql: ReadSql, account_id: string): CalendarRow[] =>
  sql
    .all<StoredCalendar>('SELECT * FROM calendar_calendars WHERE account_id=? ORDER BY position', [
      account_id,
    ])
    .map(calendar_row);
export function calendar_of(sql: ReadSql, calendar_id: string): CalendarRow | undefined {
  const row = sql.get<StoredCalendar>('SELECT * FROM calendar_calendars WHERE calendar_id=?', [
    calendar_id,
  ]);
  return row && calendar_row(row);
}
export function service_facts(connected_as: string): {
  service: ServiceName;
  cannot: readonly Cannot[];
} {
  const service = calendar_services.get(connected_as);
  if (!service) throw new Error(`No calendar service is connected as ${connected_as}.`);
  return { service: service.name, cannot: service.cannot };
}
/** All accounts that can have a calendar, also those that are off. */
export const connected_calendars = (sql: ReadSql) =>
  [...calendar_services.keys()].flatMap((service) =>
    connected_accounts(sql, service).map((account) => ({ ...account, service })),
  );

// ---- People and what they chose ---------------------------------------------------------------

/**
 * Whose choices count. An agent sees what the person sees, and the home does not say yet for whom
 * an agent looks. So the first person who opened the calendar counts.
 */
export const person_who_looks = (sql: ReadSql, viewer: Asker): string | null =>
  viewer.kind === 'person' ? viewer.id : first_person(sql);
export const first_person = (sql: ReadSql): string | null =>
  sql.get<{ person_id: string }>('SELECT person_id FROM calendar_people ORDER BY rowid')
    ?.person_id ?? null;
export const USUAL_CHOICES: CalendarChoices = {
  new_event_calendar_id: null,
  new_event_has_call: true,
  reminders_on: true,
  shows_weekends: true,
  working_hours: { weekdays: [1, 2, 3, 4, 5], from: '09:00', until: '18:00' },
};
export function choices_of(sql: ReadSql, person_id: string | null): CalendarChoices {
  const row = sql.get<{ choices: string }>(
    'SELECT choices FROM calendar_people WHERE person_id=?',
    [person_id],
  );
  return {
    ...USUAL_CHOICES,
    ...(row ? (JSON.parse(row.choices) as Partial<CalendarChoices>) : {}),
  };
}
interface ChoiceRow {
  readonly colour: Colour | null;
  readonly shown: number | null;
  readonly counts_as_my_time: number | null;
}
export type SeenCalendar = CalendarRow &
  Pick<Calendar, 'colour' | 'shown' | 'counts_as_my_time'> & {
    readonly service: ServiceName;
    readonly cannot: readonly Cannot[];
  };
/** All calendars of the home, as this person chose them. */
export function seen_calendars(sql: ReadSql, person_id: string | null): SeenCalendar[] {
  return accounts_on(sql).flatMap(({ account_id, service }) => {
    const of_account = account_colour(sql, person_id, account_id);
    const facts = service_facts(service);
    return calendars_of(sql, account_id).map((row) => {
      const choice = sql.get<ChoiceRow>(
        'SELECT colour,shown,counts_as_my_time FROM calendar_choices WHERE person_id=? AND calendar_id=?',
        [person_id, row.calendar_id],
      );
      const { followed, access } = row.fields;
      return {
        ...row,
        ...facts,
        colour: choice?.colour ?? of_account ?? row.usual_colour,
        shown: choice?.shown == null ? can_reach(access, 'busy_times') : choice.shown === 1,
        counts_as_my_time:
          choice?.counts_as_my_time == null ? !followed : choice.counts_as_my_time === 1,
      };
    });
  });
}
export const account_colour = (
  sql: ReadSql,
  person_id: string | null,
  account_id: string,
): Colour | null =>
  sql.get<{ colour: Colour | null }>(
    'SELECT colour FROM calendar_account_choices WHERE person_id=? AND account_id=?',
    [person_id, account_id],
  )?.colour ?? null;
/** The zone of the main calendar. The choice of the person comes before it, when the home keeps one. */
export function home_time_zone(sql: ReadSql, person_id: string | null): TimeZone {
  for (const { account_id, person_id: owner } of accounts_on(sql))
    if (person_id === null || owner === person_id)
      for (const { fields } of calendars_of(sql, account_id)) {
        const zone = fields.main ? known_zone(fields.time_zone) : null;
        if (zone) return zone;
      }
  return 'UTC';
}
export function choose_for_calendar(
  tx: TransactionSql,
  person_id: string,
  calendar_id: string,
  choice: Partial<ChoiceRow>,
): void {
  tx.run('INSERT OR IGNORE INTO calendar_choices(person_id,calendar_id) VALUES (?,?)', [
    person_id,
    calendar_id,
  ]);
  for (const name of ['colour', 'shown', 'counts_as_my_time'] as const)
    if (choice[name] !== undefined)
      tx.run(`UPDATE calendar_choices SET ${name}=? WHERE person_id=? AND calendar_id=?`, [
        choice[name],
        person_id,
        calendar_id,
      ]);
}
