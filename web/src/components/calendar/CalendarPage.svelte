<script lang="ts">
  /** The page of the calendar: it gives the place in the address to the calendar, and writes it back. */
  import { onDestroy, onMount, untrack } from "svelte";
  import { replaceAddress } from "../../lib/pageMove/visit";
  import { calendarAddress, readCalendarAddress } from "./address";
  import Calendar from "./Calendar.svelte";
  import type { View } from "./grid/events";
  import type { CalendarPlace } from "./place";

  let { hash }: { hash: string } = $props();
  const LAST_VIEW = "calendar-view";
  const lastView = (): View => { const kept = localStorage.getItem(LAST_VIEW); return kept === "day" || kept === "month" || kept === "agenda" ? kept : "week"; };
  const placeOf = (address: string): CalendarPlace => { const { view, ...rest } = readCalendarAddress(address); return { view: view ?? lastView(), ...rest }; };
  const start = untrack(() => placeOf(hash));
  let calendar: Calendar, written = untrack(() => hash), timer: ReturnType<typeof setTimeout> | undefined;

  /** The address waits until the page stands still, because each one is work for the whole app. */
  const SETTLES_MS = 300;
  function wrote(place: CalendarPlace): void {
    localStorage.setItem(LAST_VIEW, place.view);
    clearTimeout(timer);
    timer = setTimeout(() => { written = calendarAddress(place); replaceAddress(written); }, SETTLES_MS);
  }
  onDestroy(() => clearTimeout(timer));
  if (import.meta.env.MODE === "calendar-try") onMount(() => { window.calendarTry!.calendar = calendar; });
  // A link, a notification or the icon leads to another place while the page is open.
  $effect(() => { if (hash !== written) { written = hash; untrack(() => { clearTimeout(timer); calendar.goTo(placeOf(hash)); }); } });
</script>

<div class="calendar-page"><Calendar bind:this={calendar} size="page" {start} onplace={wrote} /></div>

<style>
  .calendar-page { position:relative; flex:1; min-height:0; }
</style>
