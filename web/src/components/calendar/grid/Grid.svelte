<script lang="ts">
  /** Draws days and events, and tells what a person did. It knows nothing of the home or of how a change is saved,
   *  and no other file looks into this folder. `events.ts` has all that goes in and out. */
  import { untrack } from "svelte";
  import { ease, TIMINGS } from "../../../lib/motion/timings";
  import { dayOf } from "../days";
  import Agenda from "./Agenda.svelte";
  import type { GridEvent, GridSettings, Told, View } from "./events";
  import MonthGrid from "./MonthGrid.svelte";
  import { monthWeeks, Pages, still } from "./pages.svelte";
  import TimeGrid from "./TimeGrid.svelte";

  let { view, day, now, events, waits, settings, ring = null, open = null, opensAt, ontold, onrange }: {
    view: View;
    /** The day that the view shows, or the day on top of the agenda. When it changes, the page slides there. */
    day: number;
    /** What the clock shows now. */
    now: number;
    events: (from: number, until: number) => GridEvent[];
    /** The events of these days are not here yet. */
    waits: (from: number, until: number) => boolean;
    settings: GridSettings;
    /** The day that the person pressed. It keeps a ring, so it is easy to find in each view. */
    ring?: number | null;
    /** The key of the event that is open. */
    open?: string | null;
    opensAt: number;
    ontold: (what: Told) => void;
    /** These days are on the screen or next to it. */
    onrange: (from: number, until: number) => void;
  } = $props();

  const pages = untrack(() => new Pages(view, day, () => settings));
  $effect.pre(() => { const goal = [view, day] as const; untrack(() => pages.follow(...goal)); });
  let root: HTMLElement, hours = $state<TimeGrid>(), list = $state<Agenda>(), hoursTop = $state<number | null>(null), zooming = $state(false);
  const layer = $derived(pages.view === "day" || pages.view === "week" ? "hours" : pages.view);
  $effect(() => {
    if (layer === "agenda") return;
    const shown = pages.offsets.flatMap((offset) => layer === "month" ? monthWeeks(pages.at(offset, "month"), settings).flatMap((week) => week.days) : pages.week(offset, pages.view));
    onrange(Math.min(...shown), Math.max(...shown) + 1);
  });

  const nodeOf = (key: string): HTMLElement | null => root.querySelector<HTMLElement>(`:is([data-page="0"], .head, .agenda) [data-event="${CSS.escape(key)}"]`);
  /** Where an event stands on the screen. Null if it is not there. */
  export function placeOf(key: string): DOMRect | null {
    const box = nodeOf(key)?.getBoundingClientRect(), around = root.getBoundingClientRect();
    return box && box.bottom > around.top && box.top < around.bottom ? box : null;
  }
  /** The time now comes onto the screen. */
  export function showNow(): void { list?.showNow(); hours?.showNow(); }
  export async function showEvent(key: string): Promise<void> {
    const found = events(pages.goal - 45, pages.goal + 45).find((event) => event.key === key);
    if (found) await hours?.showEvent(found);
  }
  /** An event that went back to its place comes from where it was. */
  export function comesFrom(key: string, from: DOMRect): void {
    const node = nodeOf(key), to = node?.getBoundingClientRect();
    if (!node || !to || still()) return;
    node.animate([{ translate: `${from.x - to.x}px ${from.y - to.y}px` }, { translate: "0 0" }], { duration: TIMINGS.move.duration * 1000, easing: getComputedStyle(node).getPropertyValue("--timing-ease") });
  }

  /** The next view comes out of the day that was pressed, and goes back into it. */
  function camera(_: Element, { entering }: { entering: boolean }) {
    const { way, x, y } = pages.camera, far = entering ? (way > 0 ? .9 : 1.1) : (way > 0 ? 1.1 : .9);
    return { duration: still() ? 0 : TIMINGS.move.duration * 1000, easing: ease, css: (t: number) => `opacity:${t}; transform-origin:${x}% ${y}%; transform:scale(${way ? far + (1 - far) * t : 1})` };
  }
</script>

<div class="root" bind:this={root} data-view={pages.view} data-today={dayOf(now)}>
  {#key layer}<div class={["layer", { zooming }]} onintrostart={() => (zooming = true)} onintroend={() => (zooming = false)} in:camera={{ entering: true }} out:camera={{ entering: false }}>
    {#if layer === "month"}<MonthGrid {pages} {events} {waits} {settings} {now} {ring} {open} told={ontold} />
    {:else if layer === "agenda"}<Agenda bind:this={list} {day} {events} {waits} {settings} {now} {ring} {open} told={ontold} {onrange} />
    {:else}<TimeGrid bind:this={hours} {pages} {events} {waits} {settings} {now} {ring} {open} {opensAt} told={ontold} bind:hours={hoursTop} />{/if}
  </div>{/key}
</div>

<style>
  .root { position:absolute; inset:0; overflow:clip; }
  .layer { position:absolute; inset:0; }
  /* Chromium keeps the words of a layer as sharp as they were in the smaller size. */
  .zooming :global(:is(.strip, .names)) { will-change:auto; }
</style>
