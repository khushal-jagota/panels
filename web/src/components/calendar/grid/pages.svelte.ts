import { ease, TIMINGS } from "../../../lib/motion/timings";
import { addMonths, daysInMonth, isWeekend, monthStart, parts, weekStart } from "../days";
import type { GridSettings, View } from "./events";

/** No moves: the person asked for none, or nobody looks. */
export const still = (): boolean => document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The day on which the page before or after stands. Days that are hidden are no step. */
export function stepped(view: View, day: number, by: -1 | 1, { weekends }: GridSettings): number {
  if (view === "month") return addMonths(monthStart(day), by);
  if (view !== "day") return day + by * 7;
  let next = day + by;
  while (!weekends && isWeekend(next)) next += by;
  return next;
}
/** The days of the week around a day, without a hidden weekend. */
export function weekOf(day: number, { firstDay, weekends }: GridSettings): number[] {
  const first = weekStart(day, firstDay), all = Array.from({ length: 7 }, (_, index) => first + index);
  return weekends ? all : all.filter((one) => !isWeekend(one));
}
/** The days that a view shows for a day. */
export const daysOf = (view: View, day: number, settings: GridSettings): number[] => view === "day" || view === "agenda" ? [day]
  : view === "week" ? weekOf(day, settings) : Array.from({ length: daysInMonth(day) }, (_, index) => monthStart(day) + index);

/** What stands on the screen while it goes to what the calendar asks for. Three pages are drawn: before, now and after. */
export class Pages {
  view = $state<View>("week");
  day = $state(0);
  /** How far the next page came in: -1 is the page before, 1 is the page after. */
  shift = $state(0);
  /** From 0, the week, to 1, one day of it that is open. In between, that day takes the room of the others. */
  spread = $state(0);
  /** How the next view comes in: deeper, or back out, from a point in percent. */
  camera = { way: 0 as -1 | 0 | 1, x: 50, y: 50 };
  private aimed = $state<number | null>(null);
  private readonly settings: () => GridSettings;
  private frame = 0;
  private settle: (() => void) | null = null;

  constructor(view: View, day: number, settings: () => GridSettings) {
    this.view = view; this.day = day; this.settings = settings; this.spread = view === "day" ? 1 : 0;
  }
  readonly moving = $derived(this.shift !== 0);
  /** The days of a page. */
  days(offset: number, view: View): number[] { return view === "day" ? [this.at(offset, view)] : this.week(offset, view); }
  week(offset: number, view: View): number[] {
    const day = this.at(offset, view), settings = this.settings();
    // A day of a hidden weekend that is open all the same shows in its whole week.
    return weekOf(day, view === "day" && isWeekend(day) ? { ...settings, weekends: true } : settings);
  }
  /** The day on which a page stands. */
  at(offset: number, view: View = this.view): number {
    if (!offset) return this.day;
    return this.aimed ?? stepped(view, this.day, offset < 0 ? -1 : 1, this.settings());
  }
  /** A jump has only the page that it goes to. */
  get offsets(): readonly number[] { return this.aimed === null ? [-1, 0, 1] : [0, this.coming]; }
  /** The day that the person goes to. All but the page that moves shows this one. */
  get goal(): number { return this.aimed ?? this.day; }
  /** The page that comes in now. It takes a press already, and the press ends the move. */
  get coming(): -1 | 0 | 1 { return this.aimed === null ? 0 : this.aimed > this.day ? 1 : -1; }
  finish(): void { this.settle?.(); }

  /** Goes to what the calendar shows now. */
  follow(view: View, day: number): void {
    if (view !== this.view) this.show(view, day);
    else if (day !== this.goal) this.go(day);
  }
  /** The fingers take the page, also while it still comes in or goes back. Gives where it stands. */
  take(): number {
    const { coming } = this, near = !coming || stepped(this.view, this.day, coming, this.settings()) === this.aimed;
    const place = near ? this.shift - coming : 0;
    this.settle?.();
    return this.shift = place;
  }
  /** The fingers pull the page. */
  drag(place: number): void { this.shift = place; }
  /** The fingers let go: the page comes, or goes back. Gives the day that is then there. */
  release(to: -1 | 0 | 1): number {
    const day = this.at(to);
    this.slide(to, day);
    return day;
  }
  private slide(to: -1 | 0 | 1, goal: number): void {
    const from = this.shift;
    if (to) this.aimed = goal;
    this.run((p) => { this.shift = from + (to - from) * p; }, () => { this.day = goal; this.aimed = null; this.shift = 0; }, Math.max(.5, Math.abs(to - from)), this.view === "agenda");
  }
  private run(draw: (p: number) => void, done: () => void, part = 1, now = false): void {
    const end = () => { cancelAnimationFrame(this.frame); this.settle = null; done(); };
    if (now || still()) return end();
    const began = performance.now(), time = TIMINGS.move.duration * 1000 * part;
    this.settle = end;
    const step = (at: number) => {
      const p = (at - began) / time;
      if (p >= 1) return end();
      draw(ease(Math.max(0, p)));
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
  /** A jump of any length looks like one page, in its direction. A second one first ends the move that runs. */
  private go(day: number): void {
    this.settle?.();
    const { view } = this, { firstDay } = this.settings();
    const same = view === "week" ? weekStart(day, firstDay) === weekStart(this.day, firstDay) : view === "month" ? monthStart(day) === monthStart(this.day) : view === "agenda" || day === this.day;
    if (same) { this.day = day; return; }
    this.slide(day > this.day ? 1 : -1, day);
  }
  private show(view: View, day: number): void {
    this.settle?.();
    const was = this.view, settings = this.settings();
    const hours = (one: View) => one === "day" || one === "week", deep = (one: View) => one === "month" ? 0 : one === "week" ? 1 : 2;
    // The month has each day at one place, so the other view grows out of that place, or goes back into it.
    const first = weekStart(monthStart(day), settings.firstDay), rows = Math.ceil((monthStart(day) - first + daysInMonth(day)) / 7), columns = weekOf(day, settings);
    const other = was === "month" ? view : was, column = columns.indexOf(day);
    this.camera = was === "agenda" || view === "agenda" ? { way: 0, x: 50, y: 50 }
      : { way: deep(view) > deep(was) ? 1 : -1, x: other === "week" || column < 0 ? 50 : ((column + .5) / columns.length) * 100, y: ((Math.floor((day - first) / 7) + .5) / rows) * 100 };
    this.day = day; this.view = view;
    const to = view === "day" ? 1 : 0;
    // A day of a hidden weekend has no place in the week out of which it could open.
    if (!hours(was) || !hours(view) || column < 0) { this.spread = to; return; }
    const from = this.spread;
    this.run((p) => { this.spread = from + (to - from) * p; }, () => { this.spread = to; });
  }
}
/** The first day of a month is the name of its page. */
export const monthWeeks = (day: number, settings: GridSettings): { days: number[]; month: number }[] => {
  const first = monthStart(day), month = parts(first).m, weeks: { days: number[]; month: number }[] = [];
  for (let at = weekStart(first, settings.firstDay); at < first + daysInMonth(first); at += 7) {
    const days = weekOf(at, settings);
    // Without the weekend, a month can begin or end with a week that has none of its days.
    if (days.some((one) => parts(one).m === month)) weeks.push({ month, days });
  }
  return weeks;
};
