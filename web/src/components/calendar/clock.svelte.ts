import { createSubscriber } from "svelte/reactivity";
import { createDateSettings } from "../../lib/dates/dateSettings.svelte";

const MINUTE = 60_000;
/** Each minute, and when the person comes back to the window: then the device can be in another zone. */
const eachLook = createSubscriber((update) => {
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => { timer = setTimeout(() => { update(); wait(); }, MINUTE - Date.now() % MINUTE); };
  wait();
  window.addEventListener("focus", update);
  document.addEventListener("visibilitychange", update);
  return () => { clearTimeout(timer); window.removeEventListener("focus", update); document.removeEventListener("visibilitychange", update); };
});

/** What the person chose about dates, and the time zone that counts. Call it while a component starts. */
export function createCalendarClock() {
  const dates = createDateSettings();
  const device = $derived.by(() => { eachLook(); return Intl.DateTimeFormat().resolvedOptions().timeZone; });
  const minute = $derived.by(() => { eachLook(); return Math.floor(Date.now() / MINUTE) * MINUTE; });
  return {
    get zone(): string { return dates.chosen.time_zone ?? device; },
    /** The start of this minute, in milliseconds. */
    get now(): number { return minute; },
    get h24(): boolean { return dates.chosen.hours === 24; },
    get firstDay(): number { return dates.chosen.first_day === "monday" ? 1 : 0; },
  };
}
export type CalendarClock = ReturnType<typeof createCalendarClock>;
