/**
 * The sample for the first try of the calendar. It answers as the home will, and keeps each change
 * in memory until a reload. It can also be slow, refuse a change, and lose its connection.
 */
import type {
  CalendarChoices,
  ChangedFields,
  DaysAnswer,
  DaysQuestion,
  EventAnswer,
  EventData,
  EventQuestion,
  OriginalStart,
  SetupAnswer,
  TimeZone,
  When,
} from '../../shared/calendar.ts';
import { ALL_WRONG, SampleHome, times_of } from './sample.ts';
import { EVENTS, MANY } from './sample_events.ts';
import type { SampleEvent } from './sample_events.ts';
import { clock_in, instant_of } from './sample_time.ts';

/** How the sample behaves now. */
export interface SampleMood {
  /** Each answer takes this long. */
  readonly answers_after_ms: number;
  readonly refuses_changes: boolean;
  readonly has_connection: boolean;
  readonly has_many_events: boolean;
  readonly is_wrong: boolean;
  readonly choices: Partial<CalendarChoices>;
}
export const USUAL_MOOD: SampleMood = {
  answers_after_ms: 80,
  refuses_changes: false,
  has_connection: true,
  has_many_events: false,
  is_wrong: false,
  choices: {},
};
export interface SampleChange {
  readonly event_id: string;
  readonly day: OriginalStart | null;
  readonly saw: ChangedFields;
  readonly wants: EventData;
}

const refused = (why: string) => ({ is: 'refused', why }) as const;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const MINUTE = 60_000;

export class ChangingSample {
  mood = USUAL_MOOD;
  private events: readonly SampleEvent[] = EVENTS;
  private readonly heard = new Set<() => void>();

  /** A screen hears of it, as it hears of news from the home. */
  set_mood(mood: Partial<SampleMood>): void {
    this.mood = { ...this.mood, ...mood };
    for (const tell of this.heard) tell();
  }
  onNews(tell: () => void): () => void {
    this.heard.add(tell);
    return () => this.heard.delete(tell);
  }
  opened(): void {}

  async setup(): Promise<SetupAnswer> {
    await this.answers();
    const setup = this.home().setup();
    return { ...setup, choices: { ...setup.choices, ...this.mood.choices } };
  }
  async days(question: DaysQuestion): Promise<DaysAnswer> {
    await this.answers();
    return this.home().days(question);
  }
  async event(question: EventQuestion): Promise<EventAnswer> {
    await this.answers();
    return this.home().event(question);
  }
  async change({ event_id, day, saw, wants }: SampleChange) {
    await this.answers();
    if (this.mood.refuses_changes) return refused('Google did not take the change');
    const zone = 'Europe/London';
    const answer = this.home().event({ event_id, day, time_zone: zone });
    if (answer.is !== 'there') return refused('This event is not there any more');
    const { event } = answer;
    const { change_details, change_own_fields } = event.rights;
    const fields = Object.keys(wants.fields).filter((field) => field !== 'colour_here');
    const own = fields.every((field) => ['reminders', 'busy', 'visibility'].includes(field));
    const allowed = own ? change_own_fields : change_details;
    if (fields.length && allowed.is === 'not_allowed') return refused(allowed.why);
    const stands = Object.entries(saw).every(([field, value]) =>
      same(value, event[field as keyof ChangedFields]),
    );
    if (!stands) return refused('Somebody else changed this event in the meantime');
    this.events = this.events.map((one) =>
      one.id === event_id ? changed(one, day, event.when, wants) : one,
    );
    return { is: 'saved' } as const;
  }

  private home(): SampleHome {
    const { is_wrong, has_many_events } = this.mood;
    return new SampleHome(
      is_wrong ? ALL_WRONG : {},
      has_many_events ? [...this.events, ...MANY] : this.events,
    );
  }
  private async answers(): Promise<void> {
    await new Promise((done) => setTimeout(done, this.mood.answers_after_ms));
    if (!this.mood.has_connection) throw new Error('The sample has no connection');
  }
}

function changed(
  event: SampleEvent,
  day: OriginalStart | null,
  was: When,
  { days, fields: all }: EventData,
): SampleEvent {
  const { calendar_id = event.calendar_id, colour_here = event.colour_here, ...fields } = all;
  const next = { ...event, calendar_id, colour_here };
  const { series } = event;
  if (!series || day === null) return { ...next, fields: { ...event.fields, ...fields } };
  const reached = times_of(event).filter(
    (one) =>
      one.day === day ||
      days === 'whole_series' ||
      (days === 'this_and_following' && one.day! >= day),
  );
  return {
    ...next,
    series: {
      ...series,
      changed: new Map([
        ...series.changed,
        ...reached.map(({ day: name, when }) => {
          const moved = fields.when && name !== day ? shifted(when, was, fields.when) : fields.when;
          return [name!, { ...series.changed.get(name!), ...fields, when: moved ?? when }] as const;
        }),
      ]),
    },
  };
}
/** The same move on the clock for another day of the series. */
function shifted(when: When, was: When, wants: When): When {
  const clocks = (one: When, zone: TimeZone) =>
    one.is === 'times'
      ? [clock_in(one.start.at, zone), clock_in(one.end.at, zone)]
      : [`${one.first}T00:00`, `${one.until}T00:00`];
  const zone = wants.is === 'times' ? (wants.start.time_zone ?? 'UTC') : 'UTC';
  const minute = (clock: string) => Date.parse(`${clock}:00Z`) / MINUTE;
  const [old, target] = [clocks(was, zone), clocks(wants, zone)];
  const [start, end] = clocks(when, zone).map((clock, index) =>
    new Date((minute(clock) + minute(target[index]!) - minute(old[index]!)) * MINUTE)
      .toISOString()
      .slice(0, 16),
  );
  if (wants.is === 'whole_days')
    return { is: 'whole_days', first: start!.slice(0, 10), until: end!.slice(0, 10) };
  const at = (clock: string) => instant_of(clock.slice(0, 10), clock.slice(11), zone);
  return {
    is: 'times',
    start: { ...wants.start, at: at(start!) },
    end: { ...wants.end, at: at(end!) },
  };
}
