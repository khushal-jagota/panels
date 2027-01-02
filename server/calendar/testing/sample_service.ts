/** The sample as a service says it, for the tests of the copy at home. */
import type { OriginalStart, When } from '../../shared/calendar.ts';
import type { Found, ServiceCalendar, ServiceEvent } from '../services/contracts.ts';
import { times_of } from './sample.ts';
import { CALENDARS, EVENTS, MADE_AT } from './sample_events.ts';

const outside = (id: string): string => `outside-${id}`;
export function service_calendars(account_id: string): readonly ServiceCalendar[] {
  return CALENDARS.filter((one) => one.account_id === account_id).map(
    ({ id, account_id: _, usual_colour: _colour, shown: _shown, ...fields }) => ({
      ...fields,
      outside_id: outside(id),
    }),
  );
}
/** All of one calendar. Outlook gives a series with its days, and Google gives each day by itself. */
export function service_found(calendar_id: string): readonly Found[] {
  const with_days = CALENDARS.find(({ id }) => id === calendar_id)?.account_id === 'harbour';
  return EVENTS.filter(
    (one) => one.calendar_id === calendar_id || one.other_calendar_ids.includes(calendar_id),
  ).flatMap((one): Found[] => {
    const place = { calendar_id: outside(calendar_id), event_id: outside(one.id) };
    const as_event = (day: OriginalStart | null, more = {}): ServiceEvent => ({
      ...one.fields,
      ...(day === null ? {} : { rule: [] }),
      ...more,
      outside: { ...place, day },
      day_alone: one.day_alone,
      shared_uid: one.shared_uid,
      organizer: one.organizer,
      guest_list_complete: one.fields.guests_can.see_guests,
      cancelled: one.cancelled,
      details_hidden: one.details_hidden,
      colour_in_service: one.colour_in_service,
      made_at: MADE_AT,
      changed_at: MADE_AT,
      version: `${one.id}-${day ?? 'all'}-1`,
      raw: { invented: true },
    });
    const event = as_event(null);
    if (!one.series) return [{ is: 'event', event }];
    const changed = [...one.series.changed].map(([day, more]) => as_event(day, more));
    const deleted = [...one.series.deleted];
    return with_days
      ? [{ is: 'series_with_days', event, changed, deleted }]
      : [
          { is: 'event', event },
          ...changed.map((day): Found => ({ is: 'event', event: day })),
          ...deleted.map((day): Found => ({ is: 'deleted', outside: { ...place, day } })),
        ];
  });
}
/** What `their_days` gives, inside `SERIES_DATES`. */
export function service_days(event_id: string): ReadonlyMap<OriginalStart, When> {
  const one = EVENTS.find(({ id }) => id === event_id);
  if (!one?.series) throw new Error(`The sample has no series ${event_id}.`);
  return new Map(
    times_of(one)
      .filter((time) => time.day !== null)
      .map(({ day, when }) => [day!, when]),
  );
}
