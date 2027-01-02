/** The rows of events. `write.ts` alone changes what the home shows. */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  Colour,
  Contact,
  DayRange,
  EventData,
  EventFields,
  FieldsInService,
  Instant,
  OriginalStart,
  SavedState,
} from '../../shared/calendar.ts';
import { same_form } from '../../shared/contact_addresses.ts';
import type { ServiceEvent } from '../services/contracts.ts';
import { end_of } from '../logic/series.ts';
import type { Series, SeriesDay } from '../logic/series.ts';
import { widest_range } from '../logic/times.ts';

/** What a service says about an event, and nobody here can change. */
export type ServiceFacts = Pick<
  ServiceEvent,
  | 'organizer'
  | 'guest_list_complete'
  | 'cancelled'
  | 'colour_in_service'
  | 'details_hidden'
  | 'made_at'
  | 'changed_at'
>;
export const NO_FACTS: ServiceFacts = {
  organizer: null,
  guest_list_complete: true,
  cancelled: false,
  colour_in_service: null,
  details_hidden: false,
  made_at: null,
  changed_at: null,
};
/** The nightly comparison found other days at the service. */
export interface TheirDays {
  readonly found_at: Instant;
  readonly dates: DayRange;
  readonly days: readonly SeriesDay[];
  /** Ours at that time, to find the cause. */
  readonly ours: readonly SeriesDay[];
}
/** An event, a series (`day` is empty), or one day of a series that stands by itself. */
export interface EventRow {
  readonly event_id: string;
  readonly day: OriginalStart | '';
  readonly account_id: string;
  /** The first one is where changes go. */
  readonly calendar_ids: readonly string[];
  readonly shared_uid: string | null;
  readonly day_alone: OriginalStart | null;
  /** It does not show. For a day, the series leaves it out. */
  readonly deleted: boolean;
  /** "This and following" ended the series before this day. An undo brings the day back. */
  readonly cut_off: boolean;
  readonly colour_here: Colour | null;
  readonly state: SavedState['is'];
  readonly state_why: string | null;
  readonly refused_change: EventData | null;
  /** The change that the home follows when it declines invitations. Null: it declines none. */
  readonly declines: { readonly act: string; readonly number: number } | null;
  readonly their_days: TheirDays | null;
  readonly facts: ServiceFacts;
  readonly fields: FieldsInService;
}
interface StoredEvent {
  event_id: string;
  day: string;
  account_id: string;
  calendar_ids: string;
  shared_uid: string | null;
  day_alone: string | null;
  deleted: number;
  cut_off: number;
  colour_here: string | null;
  state: SavedState['is'];
  state_why: string | null;
  refused_change: string | null;
  declines_act: string | null;
  declines_number: number | null;
  their_days: string | null;
  facts: string;
  fields: string;
}
const read_json = <T>(text: string | null): T | null =>
  text === null ? null : (JSON.parse(text) as T);
function event_row({ declines_act, declines_number, ...row }: StoredEvent): EventRow {
  return {
    ...row,
    calendar_ids: JSON.parse(row.calendar_ids) as string[],
    deleted: row.deleted === 1,
    cut_off: row.cut_off === 1,
    refused_change: read_json(row.refused_change),
    declines: declines_act === null ? null : { act: declines_act, number: declines_number! },
    their_days: read_json(row.their_days),
    facts: JSON.parse(row.facts) as ServiceFacts,
    fields: JSON.parse(row.fields) as FieldsInService,
  };
}
const COLUMNS = `e.event_id,e.day,e.account_id,e.calendar_ids,e.shared_uid,e.day_alone,e.deleted,e.cut_off,
  e.colour_here,e.state,e.state_why,e.refused_change,e.declines_act,e.declines_number,e.their_days,e.facts,e.fields`;
/** `where` names the table `e`. */
export const events_where = (
  sql: ReadSql,
  where: string,
  parameters: readonly (string | number)[] = [],
): EventRow[] =>
  sql
    .all<StoredEvent>(`SELECT ${COLUMNS} FROM calendar_events e WHERE ${where}`, parameters)
    .map(event_row);
export const event_at = (sql: ReadSql, event_id: string, day = ''): EventRow | undefined =>
  events_where(sql, 'e.event_id=? AND e.day=?', [event_id, day])[0];
/** The days that stand by themselves. */
export const days_by_themselves = (sql: ReadSql, event_id: string): EventRow[] =>
  events_where(sql, "e.event_id=? AND e.day<>''", [event_id]);

export const shown_fields = (row: EventRow): EventFields => ({
  ...row.fields,
  calendar_id: row.calendar_ids[0]!,
  colour_here: row.colour_here,
});
/** A series is asked for each of its days, and the rows of these days come along. */
export function series_of(row: EventRow, days: readonly EventRow[]): Series {
  return {
    when: row.fields.when,
    rule: row.fields.rule,
    deleted: new Set(days.filter((one) => one.deleted || one.cut_off).map(({ day }) => day)),
    changed: days
      .filter((one) => !one.deleted && !one.cut_off)
      .map(({ day, fields }) => ({ day, when: fields.when })),
    theirs: row.their_days,
  };
}
/** Saves the row, its place in time and its guests. */
export function save_event(tx: TransactionSql, row: EventRow): void {
  const { fields, facts, declines } = row;
  const { from, until } = widest_range(fields.when);
  const repeats = row.day === '' && fields.rule.length > 0;
  const organizer = facts.organizer?.contact_address;
  const values = {
    event_id: row.event_id,
    day: row.day,
    account_id: row.account_id,
    calendar_ids: JSON.stringify(row.calendar_ids),
    shared_uid: row.shared_uid,
    day_alone: row.day_alone,
    repeats: repeats ? 1 : 0,
    from_at: from,
    until_at: repeats ? end_of(fields) : until,
    deleted: row.deleted ? 1 : 0,
    cut_off: row.cut_off ? 1 : 0,
    cancelled: facts.cancelled ? 1 : 0,
    colour_here: row.colour_here,
    state: row.state,
    state_why: row.state_why,
    refused_change: row.refused_change && JSON.stringify(row.refused_change),
    declines_act: declines?.act ?? null,
    declines_number: declines?.number ?? null,
    their_days: row.their_days && JSON.stringify(row.their_days),
    organizer: organizer ? address_key(organizer) : null,
    facts: JSON.stringify(facts),
    fields: JSON.stringify(fields),
  };
  const names = Object.keys(values);
  const changed = names.filter((name) => name !== 'event_id' && name !== 'day');
  tx.run(
    `INSERT INTO calendar_events(${names.join()}) VALUES (${names.map((name) => `:${name}`).join()})
     ON CONFLICT(event_id,day) DO UPDATE SET ${changed.map((name) => `${name}=:${name}`).join()}`,
    values,
  );
  save_guests(tx, row);
}
/** One form for each address. A text that is no address is compared as it stands. */
export function address_key(address: string): string {
  const form = same_form(address);
  return 'key' in form ? form.key : address.toLowerCase();
}
function save_guests(
  tx: TransactionSql,
  { event_id, day, fields, facts, deleted }: EventRow,
): void {
  tx.run('DELETE FROM calendar_guests WHERE event_id=? AND day=?', [event_id, day]);
  if (deleted) return;
  const add = ({ contact_address, name }: Contact, is_guest: number): void => {
    if (contact_address)
      tx.run('INSERT OR IGNORE INTO calendar_guests VALUES (?,?,?,?,?,?)', [
        address_key(contact_address),
        event_id,
        day,
        name,
        contact_address,
        is_guest,
      ]);
  };
  for (const guest of fields.guests) if (!guest.room) add(guest, 1);
  if (facts.organizer) add(facts.organizer, 0);
}
export const remove_event = (tx: TransactionSql, event_id: string, day: string): void => {
  tx.run('DELETE FROM calendar_events WHERE event_id=? AND day=?', [event_id, day]);
};

// ---- What the service has ---------------------------------------------------------------------

export interface CopyRow {
  readonly calendar_id: string;
  readonly outside_event_id: string;
  readonly day: OriginalStart | '';
  readonly event_id: string;
  /** Only for a day of a series. */
  readonly deleted: boolean;
  readonly version: string | null;
  readonly facts: ServiceFacts | null;
  readonly fields: FieldsInService | null;
}
type StoredCopy = Omit<CopyRow, 'deleted' | 'facts' | 'fields'> & {
  readonly deleted: number;
  readonly facts: string | null;
  readonly fields: string | null;
};
const copy_row = (row: StoredCopy): CopyRow => ({
  ...row,
  deleted: row.deleted === 1,
  facts: read_json(row.facts),
  fields: read_json(row.fields),
});
export const copies_where = (
  sql: ReadSql,
  where: string,
  parameters: readonly string[],
): CopyRow[] =>
  sql
    .all<StoredCopy>(
      `SELECT calendar_id,outside_event_id,day,event_id,deleted,version,facts,fields
       FROM calendar_copies WHERE ${where}`,
      parameters,
    )
    .map(copy_row);
export function save_copy(tx: TransactionSql, row: CopyRow, raw: unknown): void {
  const json = (value: unknown) => (value == null ? null : JSON.stringify(value));
  tx.run('INSERT OR REPLACE INTO calendar_copies VALUES (?,?,?,?,?,?,?,?,?)', [
    ...[row.calendar_id, row.outside_event_id, row.day, row.event_id, row.deleted ? 1 : 0],
    ...[row.version, json(row.facts), json(row.fields), json(raw)],
  ]);
}
export const remove_copy = (
  tx: TransactionSql,
  { calendar_id, outside_event_id, day }: Pick<CopyRow, 'calendar_id' | 'outside_event_id' | 'day'>,
): void => {
  tx.run('DELETE FROM calendar_copies WHERE calendar_id=? AND outside_event_id=? AND day=?', [
    calendar_id,
    outside_event_id,
    day,
  ]);
};
/** Runs the work, and lets the screens read again if it changed something. */
export function with_revision<T>(tx: TransactionSql, work: () => T): T {
  const changes = () => tx.get<{ count: number }>('SELECT total_changes() AS count')!.count;
  const before = changes();
  const result = work();
  // A new home has no row yet.
  if (changes() !== before)
    tx.run(`INSERT INTO calendar_revision VALUES (1,1)
      ON CONFLICT(singleton) DO UPDATE SET number=number+1`);
  return result;
}
