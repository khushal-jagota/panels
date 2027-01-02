/** A service that exists only in tests. A test changes what it holds, as somebody at Google does. */
import type { BusyTimes, DayRange, OriginalStart, TimeRange, When } from '../../shared/calendar.ts';
import type {
  CalendarService,
  Found,
  NotNow,
  OutsideEvent,
  Refused,
  ServiceCalendar,
  ServiceEvent,
  Speak,
} from '../services/contracts.ts';
import { meets, widest_range } from '../logic/times.ts';

const key = ({ calendar_id, event_id, day }: OutsideEvent): string =>
  JSON.stringify([calendar_id, event_id, day]);
const place = (found: Found): OutsideEvent =>
  'outside' in found ? found.outside : found.event.outside;

/** One login. The service finds it by the address of the account. */
export class InventedAccount {
  readonly calendars: ServiceCalendar[];
  /** Each step of each calendar. The mark is the number of steps. */
  private readonly steps = new Map<string, Found[]>();
  /** What the service was asked, such as `outside-work since`. */
  readonly asked: string[] = [];
  readonly busy = new Map<string, BusyTimes>();
  readonly days = new Map<string, ReadonlyMap<OriginalStart, When>>();
  /** By the outside id of a calendar, or `list`. */
  readonly fails = new Map<string, NotNow | Refused>();
  /** Runs before each part of an answer, to change or stop something in between. */
  before_part: (calendar_id: string, part: number) => void | Promise<void> = () => {};
  part_size = 100;
  forgets_marks = false;
  /** The dates that its marks look at, as Outlook has them. Null: all. */
  follows: DayRange | null = null;
  constructor(calendars: readonly ServiceCalendar[]) {
    this.calendars = [...calendars];
  }
  put(...found: readonly Found[]): void {
    for (const one of found) {
      const { calendar_id } = place(one);
      this.steps.set(calendar_id, [...(this.steps.get(calendar_id) ?? []), one]);
    }
  }
  /** The newest state of each thing. */
  now_in(calendar_id: string): Found[] {
    const now = new Map<string, Found>();
    for (const one of this.steps.get(calendar_id) ?? []) {
      const outside = place(one);
      // A series takes its days with it.
      if (one.is === 'deleted' && outside.day === null)
        for (const [name, other] of now)
          if (place(other).event_id === outside.event_id) now.delete(name);
      now.delete(key(outside));
      if (one.is !== 'deleted' || outside.day !== null) now.set(key(outside), one);
    }
    return [...now.values()];
  }
  was_in(range: TimeRange, found: Found): boolean {
    const { calendar_id, event_id } = place(found);
    const events = 'event' in found ? [found] : (this.steps.get(calendar_id) ?? []);
    return events.some(
      (one) =>
        'event' in one &&
        place(one).event_id === event_id &&
        (one.event.rule.length > 0 || meets(widest_range(one.event.when), range)),
    );
  }
  since(calendar_id: string, mark: number): Found[] {
    return (this.steps.get(calendar_id) ?? []).slice(mark);
  }
  mark(calendar_id: string): string {
    return String(this.steps.get(calendar_id)?.length ?? 0);
  }
  event(calendar_id: string, event_id: string, day: string | null = null): ServiceEvent {
    const found = this.now_in(calendar_id).find(
      (one) => place(one).event_id === event_id && place(one).day === day,
    );
    if (!found || !('event' in found)) throw new Error(`There is no event ${event_id}.`);
    return found.event;
  }
  /** As a person who changes the event there. */
  change(event: ServiceEvent, fields: Partial<ServiceEvent>): void {
    this.put({ is: 'event', event: { ...event, ...fields, version: `${event.version}+` } });
  }
}

export function invented_service(
  facts: Pick<CalendarService, 'name' | 'cannot'>,
  accounts: ReadonlyMap<string, InventedAccount>,
): CalendarService {
  const account = (speak: Speak): InventedAccount => {
    const found = accounts.get(speak.own_address ?? '');
    if (!found) throw new Error('The home named no account that this service knows.');
    return found;
  };
  const never = async (): Promise<never> => {
    throw new Error('The copy at home changes nothing at a service.');
  };
  return {
    ...facts,
    tools_for: () => [],
    ...{ set_calendar: never, send: never },
    async find(speak, question) {
      if (!('event_id' in question)) return never();
      const of = account(speak);
      of.asked.push(`${question.calendar_id} find ${question.event_id}`);
      const now = of.now_in(question.calendar_id).find((one) => key(place(one)) === key(question));
      return now && now.is !== 'deleted' ? { is: 'yes', now } : { is: 'no' };
    },
    async calendars(speak) {
      const of = account(speak);
      of.asked.push('list');
      const fails = of.fails.get('list');
      if (fails && fails.is !== 'refused') return fails;
      return { is: 'done', calendars: structuredClone(of.calendars) };
    },
    async changed_since(speak, { calendar_id, what }) {
      const of = account(speak);
      const [first, index] =
        what.is === 'next_part' ? (JSON.parse(what.next) as [typeof what, number]) : [what, 0];
      if (index === 0) of.asked.push(`${calendar_id} ${what.is}`);
      await of.before_part(calendar_id, index);
      const fails = of.fails.get(calendar_id);
      if (fails) return fails;
      const mark = of.mark(calendar_id);
      if (first.is === 'since' && of.forgets_marks) return { is: 'mark_too_old' };
      const dates = first.is === 'dates' ? first.dates : of.follows;
      const range = dates && { from: `${dates.from}T00:00:00Z`, until: `${dates.until}T00:00:00Z` };
      const all = (
        first.is === 'since' ? of.since(calendar_id, Number(first.mark)) : of.now_in(calendar_id)
      ).filter((one) => !range || of.was_in(range, one));
      const found = structuredClone(all.slice(index, index + of.part_size));
      const next = index + of.part_size;
      return next < all.length
        ? { is: 'part', found, next: JSON.stringify([first, next]) }
        : { is: 'complete', found, mark: first.is === 'dates' ? null : { mark, dates } };
    },
    async busy(speak, { contact_addresses }) {
      const { busy } = account(speak);
      const people = contact_addresses.flatMap((address) =>
        busy.has(address) ? [[address, busy.get(address)!] as const] : [],
      );
      return { is: 'done', people: new Map(people) };
    },
    async their_days(speak, { event_id }) {
      const days = account(speak).days.get(event_id);
      return days ? { is: 'done', days } : { is: 'try_later', after_seconds: null };
    },
  };
}

export const invented_calendar = (
  outside_id: string,
  fields: Partial<ServiceCalendar> = {},
): ServiceCalendar => ({
  ...{ outside_id, name: outside_id, time_zone: 'Europe/London', main: false, holds: 'events' },
  ...{ access: 'own', followed: false, of_person: null, colour_in_service: null },
  ...{ usual_reminders: [], makes_calls: null, shared_with: [], ...fields },
});
export function invented_event(
  calendar_id: string,
  event_id: string,
  start: string,
  more: Partial<ServiceEvent> & { readonly day?: OriginalStart } = {},
): Extract<Found, { is: 'event' }> {
  const { day = null, ...fields } = more;
  const end = new Date(Date.parse(start) + 3_600_000).toISOString().replace('.000Z', 'Z');
  const at = (time: string) => ({ at: time, time_zone: 'Europe/London' });
  return {
    is: 'event',
    event: {
      outside: { calendar_id, event_id, day },
      title: event_id,
      when: { is: 'times', start: at(start), end: at(end) },
      ...{ rule: [], place: '', notes: '', call: null, guests: [], kind: { is: 'normal' } },
      guests_can: { change: false, invite: true, see_guests: true },
      ...{ reminders: { are: 'usual' }, busy: true, visibility: 'default', my_answer: null },
      ...{ day_alone: null, shared_uid: `${event_id}@sample.example`, organizer: null },
      ...{ guest_list_complete: true, cancelled: false, colour_in_service: null },
      ...{ details_hidden: false, made_at: null, changed_at: null, raw: {} },
      version: `${event_id} ${day ?? ''} 1`,
      ...fields,
    },
  };
}
