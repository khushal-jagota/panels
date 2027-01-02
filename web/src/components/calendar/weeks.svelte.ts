/** The one part of the calendar that asks for events. It keeps the weeks around the open one in memory, and it
 *  is the one way in which a change shows on the screen. It speaks to the grid and the card in days and clock
 *  times (`days.ts`), and to the home in real moments. */
import { untrack } from "svelte";
import type { Calendar, ChangedFields, EventOnDay, OpenEvent, OriginalStart, SeriesDays, SetupAnswer, TimeZone, When } from "../../../../server/shared/calendar.ts";
import { DAY, dayOf, nameOf, numberOf } from "./days";
import type { GridEvent, GridTime } from "./grid/events";
import type { CalendarHome, EventChange } from "./home";
import { clockAt, instantOf, momentAt } from "./moments";

const MINUTE = 60_000;
/** Events are kept in blocks of four weeks that start on a Monday. */
const BLOCK = 28, FIRST_MONDAY = 4;
/** So many blocks stay in memory on each side of what shows. */
const KEPT = 6;
const blockOf = (day: number): number => Math.floor((day - FIRST_MONDAY) / BLOCK);
const firstDayOf = (block: number): number => block * BLOCK + FIRST_MONDAY;

export interface EventName { readonly event_id: string; readonly day: OriginalStart | null }
export const keyOf = ({ event_id, day }: EventName): string => day === null ? event_id : `${event_id}@${day}`;

/** What a person changes. The grid gives a time, and the card and the editor give fields. */
export interface Wanted { readonly time?: GridTime; readonly fields?: ChangedFields }
/** One change on its way. Until a later read has it, it lies over what the home said. */
interface Ask extends EventName {
  readonly key: string;
  /** Null for an event that does not repeat, and while the person did not choose yet. */
  readonly days: SeriesDays | null;
  readonly wants: Wanted;
  /** How far the time moves, for the other days of a series. */
  readonly by: { readonly start: number; readonly end: number } | null;
  /** After `saved`, a read with a higher number has it. */
  readonly state: { readonly is: "choosing" | "waiting" | "sending" } | { readonly is: "saved"; readonly read: number };
}
interface Block { readonly zone: TimeZone; readonly events: readonly EventOnDay[]; readonly read: number }
interface Problem { readonly why: string; readonly ask: Ask }

/** One event, with all that the card says. */
export interface CardEvent {
  readonly key: string;
  readonly on_grid: GridEvent;
  readonly event: EventOnDay;
  /** Guests, notes and reminders come a moment after the rest. */
  readonly details: OpenEvent | null;
  readonly calendar: Calendar | null;
  /** The clock in the zone in which somebody set the time, if it shows something else there. */
  readonly elsewhere: readonly { readonly of: "start" | "end"; readonly clock: number; readonly zone: TimeZone }[];
  /** Its true minutes, if the clock changes while it runs. */
  readonly true_minutes: number | null;
  readonly tries_again: boolean;
}

interface Place { readonly whole: boolean; readonly start: number; readonly end: number; readonly endClock: number }
function placeOf(when: When, zone: TimeZone, screen: EventOnDay["on_screen"] = null): Place {
  if (when.is === "whole_days") {
    const end = numberOf(when.until) * DAY;
    return { whole: true, start: numberOf(when.first) * DAY, end, endClock: end };
  }
  const clock = (text: string | undefined, at: string) => text === undefined ? clockAt(Date.parse(at), zone) : Date.parse(`${text}:00Z`) / MINUTE;
  const start = clock(screen?.start, when.start.at), endClock = clock(screen?.end, when.end.at);
  // The clock went back in between, so the event ends where its true length ends.
  const end = endClock > start ? endClock : start + minutesOf(when);
  return { whole: false, start, end, endClock };
}
const minutesOf = (when: When & { is: "times" }): number => (Date.parse(when.end.at) - Date.parse(when.start.at)) / MINUTE;

function whenOf(to: GridTime, was: When, zone: TimeZone): When {
  if (to.whole) return { is: "whole_days", first: nameOf(dayOf(to.start)), until: nameOf(Math.max(dayOf(to.start) + 1, Math.ceil(to.end / DAY))) };
  const start = momentAt(to.start, zone), old = placeOf(was, zone);
  // An event that only moves keeps its true length, also on a day when the clock changes.
  const moves = was.is === "times" && !old.whole && old.end - old.start === to.end - to.start;
  const end = moves ? start + minutesOf(was) * MINUTE : Math.max(start, momentAt(to.end, zone));
  const set = was.is === "times" ? { start: was.start.time_zone ?? zone, end: was.end.time_zone ?? zone } : { start: zone, end: zone };
  return { is: "times", start: { at: instantOf(start), time_zone: set.start }, end: { at: instantOf(end), time_zone: set.end } };
}

/** Only an address of the web can be pressed. Anybody who sends an invitation can write the link. */
export const webLink = (link: string | null | undefined): string | null => link && /^https?:\/\//i.test(link) ? link : null;
function callOf(event: EventOnDay, calendar: Calendar | null): GridEvent["call"] {
  const link = webLink(event.call?.link);
  if (!event.call || !link) return null;
  const host = URL.canParse(link) ? new URL(link).hostname : "";
  const known = ([["meet.google.com", "Google Meet"], ["teams.microsoft.com", "Teams"], ["teams.live.com", "Teams"], ["zoom.us", "Zoom"], ["webex.com", "Webex"]] as const).find(([end]) => host === end || host.endsWith(`.${end}`));
  return { link, name: known?.[1] ?? (event.call.is === "of_service" ? calendar?.makes_calls : null) ?? "the call" };
}
function lookOf(event: EventOnDay): GridEvent["look"] {
  const { is } = event.kind;
  if (event.cancelled || event.my_answer === "no") return "no";
  if (is === "working_location" || is === "agent_run" || is === "deadline") return "quiet";
  if (is === "out_of_office") return "out";
  return event.my_answer === "waiting" || event.my_answer === "maybe" ? event.my_answer : "plain";
}

export class Weeks {
  /** The accounts, the calendars and the choices of the person. */
  setup = $state.raw<SetupAnswer | null>(null);
  /** The last question got no answer. */
  failed = $state(false);
  private blocks = $state.raw<ReadonlyMap<number, Block>>(new Map());
  private asks = $state.raw<readonly Ask[]>([]);
  private problems = $state.raw<ReadonlyMap<string, Problem>>(new Map());
  private opened = $state.raw<{ readonly name: EventName; readonly details: OpenEvent | null } | null>(null);

  private readonly home: CalendarHome;
  private readonly clock: { readonly zone: TimeZone; readonly now: number };
  private readonly calendars: () => readonly string[] | null;
  private readonly goesBack: (key: string) => void;
  private range = { from: 0, until: 0 };
  private reads = 0;
  /** The last read that was sent for each block. An answer to an older one does not count. */
  private readonly sent = new Map<number, number>();

  /** Call it while a component starts. */
  constructor(home: CalendarHome, clock: { readonly zone: TimeZone; readonly now: number }, calendars: () => readonly string[] | null,
    /** Called just before an event goes back to its old place. */
    goesBack: (key: string) => void) {
    this.home = home; this.clock = clock; this.calendars = calendars; this.goesBack = goesBack;
    $effect(() => { void clock.zone; void calendars(); untrack(() => this.readAgain()); });
    $effect(() => home.onNews(() => this.readAgain()));
  }

  // ---- What shows ---------------------------------------------------------------------------

  /** The days from `from` to `until`, without `until`, show now. Call it again when that changes. */
  show(from: number, until: number): void {
    this.range = { from, until };
    const first = blockOf(from) - 1, last = blockOf(until - 1) + 1;
    this.readMissing(first, last);
    const far = [...this.blocks.keys()].filter((block) => block < first - KEPT || block > last + KEPT);
    if (!far.length) return;
    for (const block of far) this.sent.delete(block);
    this.blocks = new Map([...this.blocks].filter(([block]) => !far.includes(block)));
  }
  private readMissing(first: number, last: number): void {
    const missing: number[] = [];
    for (let block = first; block <= last; block++) if (!this.sent.has(block)) missing.push(block);
    if (missing.length) void this.read(missing[0]!, missing.at(-1)!);
  }
  readAgain(): void {
    void this.home.setup().then((setup) => { this.setup = setup; }, () => { this.failed = true; });
    const blocks = [...this.sent.keys()];
    if (blocks.length) void this.read(Math.min(...blocks), Math.max(...blocks));
    if (this.opened) void this.readDetails(this.opened.name);
  }
  private async read(first: number, last: number): Promise<void> {
    const read = ++this.reads, zone = this.clock.zone, blocks = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    for (const block of blocks) this.sent.set(block, read);
    try {
      const { events } = await this.home.days({ dates: { from: nameOf(firstDayOf(first)), until: nameOf(firstDayOf(last + 1)) }, time_zone: zone, calendar_ids: this.calendars() });
      const next = new Map(this.blocks);
      for (const block of blocks) if (this.sent.get(block) === read) {
        const from = firstDayOf(block) * DAY, until = firstDayOf(block + 1) * DAY;
        next.set(block, { zone, read, events: events.filter((event) => { const { start, end } = placeOf(event.when, zone, event.on_screen); return start < until && Math.max(end, start + 1) > from; }) });
      }
      this.blocks = next;
      this.failed = false;
      this.asks = this.asks.filter(({ state }) => state.is !== "saved" || [...this.blocks.values()].some((block) => block.read <= state.read));
    } catch {
      this.failed = true;
      for (const block of blocks) if (this.sent.get(block) === read && !this.blocks.has(block)) this.sent.delete(block);
    }
  }
  /** After a question without an answer. */
  again(): void { this.failed = false; this.readAgain(); this.show(this.range.from, this.range.until); }
  /** True until the events of these days are here for the first time. */
  waits(from: number, until: number): boolean {
    for (let block = blockOf(from); block <= blockOf(until - 1); block++) if (!this.blocks.has(block)) return true;
    return false;
  }

  /** Every event in memory, with the changes that lie over it. */
  private readonly known = $derived.by(() => {
    const found = new Map<string, { event: EventOnDay; zone: TimeZone }>();
    for (const block of this.blocks.values()) for (const event of block.events) found.set(keyOf(event), { event, zone: block.zone });
    if (this.opened?.details && !found.has(keyOf(this.opened.details))) found.set(keyOf(this.opened.details), { event: this.opened.details, zone: this.clock.zone });
    for (const [key, one] of found) for (const ask of this.asks) if (reaches(ask, one.event)) found.set(key, { ...found.get(key)!, event: this.changed(found.get(key)!.event, ask) });
    return found;
  });
  private readonly calendarOf = $derived(new Map(this.setup?.calendars.map((one) => [one.id, one])));
  private readonly drawn = $derived([...this.known.values()].map(({ event, zone }) => this.draw(event, zone))
    .sort((a, b) => Number(b.whole) - Number(a.whole) || a.start - b.start));
  events(from: number, until: number): GridEvent[] {
    return this.drawn.filter((event) => event.start < until * DAY && Math.max(event.end, event.start + 1) > from * DAY);
  }
  /** The days on which something starts, for the dots in a small month. Something that is there on each working
   *  day says nothing about a day, and neither does the place where a person works. */
  daysWithEvents(from: number, until: number): number[] {
    queueMicrotask(() => this.readMissing(blockOf(from), blockOf(until - 1)));
    const starts = new Map<string, number[]>();
    for (const { key, start, workplace, agent } of this.events(from, until)) {
      const event = key.split("@")[0]!;
      if (!workplace && agent === null) starts.set(event, [...starts.get(event) ?? [], dayOf(start)]);
    }
    const daily = (days: number[]) => days.some((day) => [1, 2, 3, 4].every((by) => days.includes(day + by)));
    return [...starts.values()].filter((days) => !daily(days)).flat();
  }
  /** Of a day, for the first look at an event that an address names. */
  dayOf(key: string): number | null {
    const found = this.drawn.find((event) => event.key === key);
    return found ? dayOf(found.start) : null;
  }

  private draw(event: EventOnDay, zone: TimeZone): GridEvent {
    const { now, zone: here } = this.clock, calendar = this.calendarOf.get(event.calendar_id) ?? null, key = keyOf(event);
    const place = placeOf(event.when, here, zone === here ? event.on_screen : null);
    const { when, kind } = event, nowClock = clockAt(now, here);
    return {
      key, ...place,
      title: event.title || (event.details_hidden ? "Busy" : "No title"),
      colour: event.colour_here ?? event.colour_in_service ?? calendar?.colour ?? "colour-steel",
      look: lookOf(event),
      workplace: kind.is === "working_location",
      place: event.place,
      agent: kind.is === "agent_run" || kind.is === "deadline" ? kind.agent.name : null,
      call: callOf(event, calendar),
      othersDeclined: event.all_others_declined,
      problem: this.problems.get(key)?.why ?? (event.state.is === "refused" ? event.state.why : null),
      over: when.is === "whole_days" ? place.end <= nowClock : Math.max(Date.parse(when.end.at), Date.parse(when.start.at) + MINUTE) <= now,
      startsIn: when.is === "whole_days" ? place.start - nowClock : Math.round((Date.parse(when.start.at) - now) / MINUTE),
    };
  }
  /** What the clock of the person shows now. */
  get now(): number { return clockAt(this.clock.now, this.clock.zone); }

  // ---- One event ------------------------------------------------------------------------------

  /** Opens an event in the card. Gives its key, or why it is not there. Null as a day takes the nearest day of a series. */
  async open(name: EventName): Promise<string | "gone" | "not_read" | "failed"> {
    const known = this.known.has(keyOf(name));
    this.opened = { name, details: this.opened && keyOf(this.opened.name) === keyOf(name) ? this.opened.details : null };
    const answer = await this.readDetails(name);
    return known && answer === "failed" ? keyOf(name) : answer;
  }
  private async readDetails(name: EventName): Promise<string> {
    try {
      const answer = await this.home.event({ ...name, time_zone: this.clock.zone });
      if (!this.opened || keyOf(this.opened.name) !== keyOf(name)) return "gone";
      if (answer.is !== "there") { if (!this.known.has(keyOf(name))) this.opened = null; return answer.is; }
      const found = { event_id: answer.event.event_id, day: answer.event.day };
      this.opened = { name: found, details: answer.event };
      return keyOf(found);
    } catch { return "failed"; }
  }
  /** The name of an event that the grid showed. */
  nameOf(key: string): EventName | null { const event = this.known.get(key)?.event; return event ? { event_id: event.event_id, day: event.day } : null; }
  close(): void { this.opened = null; }
  readonly card = $derived.by((): CardEvent | null => {
    if (!this.opened) return null;
    const { name, details } = this.opened, key = keyOf(name), known = this.known.get(key);
    if (!known) return null;
    const { event, zone } = known, { when } = event, here = this.clock.zone, on_grid = this.draw(event, zone);
    const elsewhere: CardEvent["elsewhere"] = when.is === "whole_days" ? [] : (["start", "end"] as const).flatMap((of) => {
      const { at, time_zone } = when[of], clock = time_zone && clockAt(Date.parse(at), time_zone);
      if (!time_zone || clock === (of === "start" ? on_grid.start : on_grid.endClock) || of === "end" && time_zone === when.start.time_zone) return [];
      return [{ of, clock: clock as number, zone: time_zone }];
    });
    const minutes = when.is === "times" ? minutesOf(when) : null;
    return { key, on_grid, event, details: details && { ...details, ...event }, calendar: this.calendarOf.get(event.calendar_id) ?? null, elsewhere,
      true_minutes: minutes !== null && minutes !== on_grid.endClock - on_grid.start ? minutes : null,
      tries_again: this.problems.has(key) || Boolean(details?.refused_change) };
  });

  // ---- Changes --------------------------------------------------------------------------------

  /** The change that waits until the person says which days of the series it means. Its card calls `choose`. */
  get choosing(): { readonly key: string; readonly wants: Wanted } | null { return this.asks.find(({ state }) => state.is === "choosing") ?? null; }
  /** Shows a change at once and sends it. If it does not hold, the event goes back and says why. */
  change(key: string, wants: Wanted, days: SeriesDays | null = null): void {
    const known = this.known.get(key);
    if (!known) return;
    const { event, zone } = known, { event_id, day } = event, old = placeOf(event.when, this.clock.zone, zone === this.clock.zone ? event.on_screen : null);
    const ask: Ask = { event_id, day, key, days, wants, by: wants.time ? { start: wants.time.start - old.start, end: wants.time.end - old.end } : null,
      state: { is: event.repeats === "series" && !days ? "choosing" : "waiting" } };
    this.forget(key);
    this.asks = this.asks.filter(({ state }) => state.is !== "choosing");
    // Of many fast changes only the last one goes out.
    const last = this.asks.findLast((one) => one.event_id === event_id);
    if (ask.state.is === "waiting" && last?.state.is === "waiting" && last.key === key && last.days === days) {
      this.asks = this.asks.map((one) => one === last ? { ...ask, wants: { time: wants.time ?? last.wants.time, fields: { ...last.wants.fields, ...wants.fields } }, by: ask.by && last.by ? { start: last.by.start + ask.by.start, end: last.by.end + ask.by.end } : ask.by ?? last.by } : one);
    } else this.asks = [...this.asks, ask];
    void this.send(event_id);
  }
  /** Null gives the change up. */
  choose(days: SeriesDays | null): void {
    const ask = this.asks.find(({ state }) => state.is === "choosing");
    if (!ask) return;
    this.asks = this.asks.filter((one) => one !== ask);
    if (days) this.change(ask.key, ask.wants, days);
  }
  tryAgain(key: string): void {
    const problem = this.problems.get(key), refused = this.opened?.details?.refused_change;
    if (problem) this.change(key, problem.ask.wants, problem.ask.days);
    else if (refused) this.change(key, { fields: refused.fields }, refused.days);
  }
  /** The person read why, and leaves the event as it is. */
  forget(key: string): void {
    if (this.problems.has(key)) this.problems = new Map([...this.problems].filter(([one]) => one !== key));
  }

  /** One change of an event is on its way at a time, so an answer that comes late is never an old one. */
  private async send(event_id: string): Promise<void> {
    const mine = this.asks.filter((one) => one.event_id === event_id);
    if (mine.some(({ state }) => state.is === "sending")) return;
    const ask = mine.find(({ state }) => state.is === "waiting");
    if (!ask) return;
    const before = this.saved(ask), sending: Ask = { ...ask, state: { is: "sending" } };
    this.asks = this.asks.map((one) => one === ask ? sending : one);
    let why: string | null = null;
    if (before) try {
      const answer = await this.home.change(this.changeOf(ask, before));
      if (answer.is !== "saved") why = answer.why;
    } catch { why = "Regular Staff cannot be reached"; }
    if (why === null) {
      const saved: Ask = { ...sending, state: { is: "saved", read: this.reads } };
      this.asks = this.asks.map((one) => one === sending ? saved : one);
    } else {
      // A newer change of the same event goes out next, and only its own answer counts.
      const newer = this.asks.some((one) => one.key === ask.key && one.state.is === "waiting");
      if (!newer) this.goesBack(ask.key);
      this.asks = this.asks.filter((one) => one !== sending);
      if (!newer) this.problems = new Map(this.problems).set(ask.key, { why, ask });
    }
    if (this.asks.some((one) => one.event_id === event_id && one.state.is === "waiting")) void this.send(event_id);
    else if (why === null) this.readAgain();
  }
  /** The event as the home has it now, also if the last read is older than the last change. */
  private saved(ask: Ask): EventOnDay | null {
    for (const block of this.blocks.values()) for (const event of block.events) if (keyOf(event) === ask.key)
      return this.asks.filter((one) => one.state.is === "saved" && reaches(one, event)).reduce((now, one) => this.changed(now, one), event);
    const details = this.opened?.details;
    return details && keyOf(details) === ask.key ? details : null;
  }
  private changeOf({ event_id, day, key, days, wants }: Ask, before: EventOnDay): EventChange {
    const fields: ChangedFields = { ...wants.fields, ...(wants.time ? { when: whenOf(wants.time, before.when, this.clock.zone) } : {}) };
    const details = this.opened?.details, all: Partial<OpenEvent> = { ...(details && keyOf(details) === key ? details : {}), ...before };
    const saw = Object.fromEntries(Object.keys(fields).filter((field) => field in all).map((field) => [field, all[field as keyof OpenEvent]])) as ChangedFields;
    return { event_id, day, saw, wants: { days, fields } };
  }
  /** An event with one change over it. */
  private changed(event: EventOnDay, ask: Ask): EventOnDay {
    const next = { ...event, ...ask.wants.fields }, zone = this.clock.zone;
    if (ask.wants.fields?.when) next.on_screen = null;
    if (!ask.wants.time) return next;
    const old = placeOf(event.when, zone), { time } = ask.wants;
    const to = keyOf(event) === ask.key ? time : { whole: time.whole, start: old.start + ask.by!.start, end: old.end + ask.by!.end };
    return { ...next, when: whenOf(to, event.when, zone), on_screen: null };
  }
}
/** A change of a series reaches more than one day. */
const reaches = (ask: Ask, event: EventOnDay): boolean => ask.event_id === event.event_id
  && (ask.day === event.day || ask.days === "whole_series" || ask.days === "this_and_following" && (event.day ?? "") >= (ask.day ?? ""));
