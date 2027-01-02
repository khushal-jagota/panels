// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { expect, test, vi } from "vitest";
import { ChangingSample } from "../../server/calendar/testing/changing_sample.ts";
import { DAY, numberOf } from "../src/components/calendar/days";
import type { ChangeAnswer, EventChange } from "../src/components/calendar/home";
import type { GridEvent } from "../src/components/calendar/grid/events";
import { placeBars } from "../src/components/calendar/grid/layout";
import { momentAt } from "../src/components/calendar/moments";
import { Weeks } from "../src/components/calendar/weeks.svelte";
import { createMomentumGuess } from "../src/lib/pageSwipe/logic/momentum";
import { turnInPlace } from "../src/lib/pageSwipe/turnInPlace";

const clock = { zone: "Europe/London", now: Date.parse("2027-01-12T10:42:00Z") };
const at = (day: string, hour: number, minute = 0) => numberOf(day) * DAY + hour * 60 + minute;

async function opened(home: ChangingSample, day: string): Promise<{ weeks: Weeks; back: string[]; of: (key: string) => GridEvent | undefined; end: () => void }> {
  home.mood = { ...home.mood, answers_after_ms: 0 };
  const back: string[] = [];
  let weeks!: Weeks;
  const end = $effect.root(() => { weeks = new Weeks(home, clock, () => null, (key) => back.push(key)); });
  flushSync();
  const from = numberOf(day) - 7, of = (key: string) => weeks.events(from, from + 14).find((event) => event.key === key);
  weeks.show(from, from + 14);
  await vi.waitFor(() => expect(weeks.waits(from, from + 14)).toBe(false));
  return { weeks, back, of, end };
}

/** Each change waits until the test answers it. */
class SlowSample extends ChangingSample {
  sent: { change: EventChange; answer: (answer?: ChangeAnswer) => void }[] = [];
  override change(change: EventChange): ReturnType<ChangingSample["change"]> {
    return new Promise((done) => this.sent.push({ change, answer: (answer) => done((answer ?? super.change(change)) as Awaited<ReturnType<ChangingSample["change"]>>) }));
  }
}

test("many fast changes end at the last one, and a late answer does not bring the event back", async () => {
  const home = new SlowSample(), { weeks, back, of, end } = await opened(home, "2027-01-12");
  const moves = (hour: number) => weeks.change("printer", { time: { whole: false, start: at("2027-01-12", hour), end: at("2027-01-12", hour, 30) } });
  const hour = () => (of("printer")!.start - at("2027-01-12", 0)) / 60;
  expect(hour()).toBe(13);
  for (const to of [14, 15, 16]) { moves(to); expect(hour()).toBe(to); }
  expect(home.sent).toHaveLength(1);
  // The first answer is a refusal, and a newer change is on its way: nothing goes back.
  home.sent[0]!.answer({ is: "refused", why: "No" });
  await vi.waitFor(() => expect(home.sent).toHaveLength(2));
  expect([hour(), back]).toEqual([16, []]);
  home.sent[1]!.answer();
  await vi.waitFor(() => expect(weeks["asks"]).toEqual([]));
  expect(hour()).toBe(16);
  // The last one is refused: the event goes back to what the home has, with the reason.
  moves(18);
  home.sent[2]!.answer({ is: "refused", why: "No" });
  await vi.waitFor(() => expect(back).toEqual(["printer"]));
  expect([hour(), of("printer")!.problem]).toEqual([16, "No"]);
  end();
});

test("an event stands at its clock time on the days when the clock changes, and keeps its true length when it moves", async () => {
  const london = clock.zone, utc = (day: string, hour: number, minute = 0) => new Date(momentAt(at(day, hour, minute), london)).toISOString().slice(0, 16);
  // 01:30 does not exist on 28 March, and comes twice on 25 October.
  expect([utc("2027-03-28", 1, 30), utc("2027-03-28", 3), utc("2026-10-25", 1, 30), utc("2026-10-25", 2)]).toEqual(["2027-03-28T01:30", "2027-03-28T02:00", "2026-10-25T00:30", "2026-10-25T02:00"]);
  expect(new Date(momentAt(at("2027-03-14", 2, 30), "America/New_York")).toISOString()).toBe("2027-03-14T07:30:00.000Z");

  const home = new SlowSample(), { weeks, of, end } = await opened(home, "2026-10-25");
  const twice = of("clock-twice")!;
  // 30 minutes that start at 01:45 and end at 01:15.
  expect([twice.start, twice.endClock, twice.end]).toEqual([at("2026-10-25", 1, 45), at("2026-10-25", 1, 15), at("2026-10-25", 2, 15)]);
  // Five hours that the clock shows as 23:00 to 03:00. A day later they are five hours still.
  const night = of("clock-back")!;
  weeks.change("clock-back", { time: { whole: false, start: night.start + DAY, end: night.end + DAY } });
  expect(home.sent[0]!.change.wants!.fields.when).toMatchObject({ start: { at: "2026-10-25T23:00:00Z" }, end: { at: "2026-10-26T04:00:00Z" } });
  end();
});

test("a long event goes on over a hidden weekend", () => {
  const monday = numberOf("2027-01-11"), days = [0, 1, 2, 3, 4].map((one) => monday + one);
  const long = (key: string, from: number, until: number) => ({ key, whole: true, start: (monday + from) * DAY, end: (monday + until) * DAY, workplace: false, agent: null }) as GridEvent;
  const bars = placeBars([long("to sunday", 3, 7), long("only saturday", 5, 6), long("from sunday", -1, 1)], days);
  expect(bars.map(({ event, from, to, before, after }) => [event.key, from, to, before, after])).toEqual([["from sunday", 0, 0, true, false], ["to sunday", 3, 4, false, true]]);
});

test("Safari says nothing of a scroll that runs on, so it is told from fingers by how it falls", () => {
  const runs = (deltas: number[], ms = 8) => { const guess = createMomentumGuess(); let time = 0; return deltas.map((delta) => guess(delta, time += ms)); };
  expect(runs([12, 20, 31, 28, 33, 30, 24, 29, 22, 27, 21, 25])).not.toContain(true);
  const tail = Array.from({ length: 40 }, (_, step) => Math.max(1, Math.round(38 * 0.93 ** step)));
  const found = runs([20, 31, 40, ...tail]);
  expect(found.slice(12)).not.toContain(false);
  // New fingers during the tail count at once.
  expect(runs([40, ...tail.slice(0, 12), 30]).at(-1)).toBe(false);
});

test("fingers that rest let the page go back, because nothing says that they left", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const node = document.createElement("div"), places: number[] = [], ends: number[] = [];
  Object.defineProperty(node, "clientWidth", { value: 1000 });
  const stop = turnInPlace(node, { begin: () => -0.1, travel: (place) => places.push(place), end: (to) => ends.push(to) });
  for (let step = 0; step < 6; step++) node.dispatchEvent(new WheelEvent("wheel", { deltaX: 20 + step % 3, cancelable: true }));
  // It goes on from where the page stood.
  expect(places[0]).toBeCloseTo(-0.1, 1);
  expect(places.at(-1)).toBeGreaterThan(-0.05);
  expect(ends).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(ends).toHaveLength(1);
  stop(); vi.useRealTimers();
});
