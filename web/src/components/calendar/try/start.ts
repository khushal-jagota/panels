/** The place for the first try of the calendar: the sample instead of a home, and a clock that starts on the day
 *  of the sample. Only a build with `--mode calendar-try` has it (`scripts/calendar-try.ts`). */
import { mount } from "svelte";
import { ChangingSample } from "../../../../../server/calendar/testing/changing_sample.ts";
import type Calendar from "../Calendar.svelte";
import { useCalendarHome } from "../home";
import Switches from "./Switches.svelte";

declare global { interface Window { calendarTry?: { readonly sample: ChangingSample; calendar?: Calendar } } }

export const CLOCK = "calendar-try-clock";
export const CLOCKS = { "2027-01-12T10:42:00Z": "12 January", "2026-10-25T00:20:00Z": "The clock goes back", "2027-03-28T00:20:00Z": "The clock goes forward" };
const start = Date.parse(localStorage.getItem(CLOCK) ?? Object.keys(CLOCKS)[0]!) - Date.now();
const DeviceDate = Date;
window.Date = class extends DeviceDate {
  constructor(...args: unknown[]) { super(...(args.length ? args : [DeviceDate.now() + start]) as [number]); }
  static now(): number { return DeviceDate.now() + start; }
} as DateConstructor;

const sample = new ChangingSample();
useCalendarHome(sample);
window.calendarTry = { sample };
mount(Switches, { target: document.body, props: { sample } });
