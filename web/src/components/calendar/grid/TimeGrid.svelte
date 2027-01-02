<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { ease, TIMINGS } from "../../../lib/motion/timings";
  import { turnInPlace } from "../../../lib/pageSwipe/turnInPlace";
  import Float from "../parts/Float.svelte";
  import { press } from "../parts/press";
  import { clock, DAY, dayLong, dayName, dayOf, parts, short, weekStart, WEEKDAYS } from "../days";
  import Event from "./Event.svelte";
  import type { GridEvent, GridSettings, Told } from "./events";
  import { isLong, placeBars, placeDay } from "./layout";
  import { still, type Pages } from "./pages.svelte";

  let { pages, events, waits, settings, now, ring, open, opensAt, told, hours = $bindable() }: {
    pages: Pages; events: (from: number, until: number) => GridEvent[]; waits: (from: number, until: number) => boolean; settings: GridSettings;
    now: number; ring: number | null; open: string | null;
    /** The minute of the day at the top when the page opens. */
    opensAt: number;
    told: (what: Told) => void;
    /** Where the hours were, also after a look at the month. */
    hours: number | null;
  } = $props();

  const HOUR = 52, LANES = 3;
  /** Gray shapes at usual times, while the events load. */
  const SHAPES: [number, number][][] = [[[9.5, .5], [11, 1], [14, 2.5]], [[9.5, .5], [11, .75], [13, 1.5]], [[9.5, .5], [10.5, 1.25], [14, 1]], [[10, 2], [14.5, .75], [16, 1]], [[9.5, .5], [12.5, 1.5], [15, 1]], [[11, 3]], [[13, 2]]];
  let scroller = $state<HTMLDivElement>(), head = $state<HTMLDivElement>(), wide = $state(800);
  const today = $derived(dayOf(now));

  // While this view goes away, the calendar has its next view already.
  let own = untrack(() => pages.view === "day" ? "day" as const : "week" as const);
  const mode = $derived(pages.view === "day" || pages.view === "week" ? (own = pages.view) : own);

  onMount(() => { scroller!.scrollTop = hours ?? (opensAt / 60) * HOUR - 8; return () => cancelAnimationFrame(rolling); });
  let rolling = 0;
  function roll(top: number): void {
    cancelAnimationFrame(rolling);
    const node = scroller!, first = node.scrollTop, last = Math.max(0, Math.min(top, node.scrollHeight - node.clientHeight)), began = performance.now();
    if (still()) { node.scrollTop = last; return; }
    const step = (at: number) => { const p = Math.min(1, Math.max(0, at - began) / (TIMINGS.move.duration * 1000)); node.scrollTop = first + (last - first) * ease(p); if (p < 1) rolling = requestAnimationFrame(step); };
    rolling = requestAnimationFrame(step);
  }
  /** The hours come to a minute of the day, if it is not on the screen. */
  function bring(minute: number, above: number, below: number): void {
    const at = (minute / 60) * HOUR, view = scroller!.clientHeight - head!.offsetHeight;
    if (at < scroller!.scrollTop + above || at > scroller!.scrollTop + view - below) roll(at - view / 3);
  }
  export const showNow = (): void => bring(now % DAY, 20, 60);
  /** An event that opens from another place is scrolled to. */
  export async function showEvent(event: GridEvent): Promise<void> {
    if (isLong(event)) return;
    await tick();
    if (scroller) bring(event.start % DAY, 0, 30);
  }

  /** One day of the week opens in its place, and the others make room. */
  const opening = $derived(pages.spread > 0 && pages.spread < 1);
  const share = (day: number) => opening && day !== pages.day ? 1 - pages.spread : 1;
  interface Page { key: string; offset: number; days: number[]; long: GridEvent[]; timed: GridEvent[] }
  /** While this view goes away, the pages beside it belong to the next one. */
  const offsets = $derived(pages.view === mode ? pages.offsets : [0]);
  const shown = $derived(offsets.map((offset): Page => {
    const days = opening && !offset ? pages.week(0, mode) : pages.days(offset, mode), list = events(days[0]!, days.at(-1)! + 1);
    return { key: `${days.length} ${days[0]}`, offset, days, long: list.filter(isLong), timed: list.filter((event) => !isLong(event)) };
  }));
  // The names of the days stay on top, also when one day is open. They move only when the week changes.
  const firstOf = (offset: number) => weekStart(pages.at(offset, mode), settings.firstDay);
  const names = $derived(offsets.filter((offset) => !offset || mode === "week" || firstOf(offset) !== firstOf(0)).map((offset) => ({ offset, days: pages.week(offset, mode) })));
  const stands = $derived(mode === "day" && pages.moving && firstOf(Math.sign(pages.shift)) === firstOf(0));
  const lanesOf = (page: Page) => {
    const bars = placeBars(page.long, page.days), most = Math.max(0, ...bars.map((bar) => bar.lane + 1)), cut = most > LANES;
    const more = page.days.map((_, index) => cut ? bars.filter((bar) => bar.from <= index && bar.to >= index && bar.lane >= LANES - 1).length : 0);
    return { bars: bars.filter((bar) => !cut || bar.lane < LANES - 1), more, rows: Math.min(most, LANES) };
  };
  const tops = $derived(shown.map(lanesOf));
  const rows = $derived(Math.max(1, ...tops.filter((_, index) => !shown[index]!.offset || pages.moving).map((top) => top.rows)));
  const nowMinute = $derived(now % DAY), nowHere = $derived(pages.days(0, mode).includes(today));
  const off = (offset: number) => offset !== 0 && offset !== pages.coming;

  let more = $state<{ day: number; at: HTMLElement } | null>(null);
  const pressName = (day: number) => told(mode === "week" ? { is: "into_day", day } : day === pages.goal ? { is: "out_of_day" } : { is: "to_day", day });
  const sideways = (node: HTMLElement) => turnInPlace(node, {
    begin: () => { more = null; return pages.take(); },
    travel: (place) => pages.drag(place),
    end: (to) => { const day = pages.release(to); if (to) told({ is: "turned", day }); },
  });
</script>

<div class={["grid", { opening }]} bind:this={scroller} {@attach sideways} onscroll={() => (hours = scroller!.scrollTop)} style:--hour={`${HOUR}px`} style:--hours={settings.h24 ? "56px" : "68px"}>
  <div class="head" bind:this={head} style:--lanes={rows}>
    <div></div>
    <div class="window">
      {#each names as week (week.days[0])}
        <div class={["names", { one: mode === "day" }]} style:transform={`translateX(${!week.offset && stands ? 0 : (week.offset - pages.shift) * 100}%)`} inert={off(week.offset)}>{#each week.days as day (day)}{@const p = parts(day)}{@const on = mode === "day" && day === pages.goal}
          <button type="button" class={["name", { today: day === today, past: day < today, on, chosen: mode === "week" && day === ring }]} aria-pressed={mode === "day" ? on : undefined} title={on ? "Back to the week" : dayLong(day)}
            {@attach press(() => pressName(day))} tabindex={week.offset ? -1 : 0}><span>{short(WEEKDAYS[p.w]!)} <b>{p.d}</b></span></button>{/each}</div>
      {/each}
      {#each shown as page, index (page.key)}
        {@const top = tops[index]!}
        <div class="strip" style:transform={`translateX(${(page.offset - pages.shift) * 100}%)`} inert={off(page.offset)}>
          <div class="long" style:grid-template-columns={page.days.map((day) => `minmax(0, ${page.offset ? 1 : share(day)}fr)`).join(" ")}>
            {#each top.bars as bar (bar.event.key)}
              <div class={["bar", { first: !bar.from && !bar.before, last: bar.to === page.days.length - 1 && !bar.after }]} style:grid-column={`${bar.from + 1} / ${bar.to + 2}`} style:grid-row={bar.lane + 1}>
                <Event event={bar.event} h24={settings.h24} open={open === bar.event.key} line time={false} before={bar.before} after={bar.after} onopen={() => told({ is: "open", key: bar.event.key })} />
              </div>
            {/each}
            {#each top.more as count, column (column)}{#if count}
              <button type="button" class="more" style:grid-column={column + 1} style:grid-row={LANES} aria-haspopup="dialog" aria-expanded={more?.day === page.days[column]} onclick={(event) => (more = { day: page.days[column]!, at: event.currentTarget })}>+{count} more</button>{/if}{/each}
          </div>
        </div>
      {/each}
    </div>
  </div>

  <div class="body" style:height={`${HOUR * 24}px`}>
    <div class="hours">
      {#each { length: 23 } as _, i (i)}{#if !(nowHere && Math.abs(nowMinute - (i + 1) * 60) < 16)}<span style:top={`${(i + 1) * HOUR}px`}>{clock((i + 1) * 60, settings.h24)}</span>{/if}{/each}
      {#if nowHere}<span class="now" style:top={`${(nowMinute / 60) * HOUR}px`}>{clock(now, settings.h24)}</span>{/if}
    </div>
    <div class="window" bind:clientWidth={wide}>
      {#each shown as page (page.key)}
        <div class="strip days" data-page={page.offset} style:transform={`translateX(${(page.offset - pages.shift) * 100}%)`} inert={off(page.offset)}>
          {#each page.days as day (day)}
            {@const list = placeDay(page.timed.filter((event) => dayOf(event.start) <= day && dayOf(Math.max(event.start, event.end - 1)) >= day), day, (20 / HOUR) * 60)}
            {@const part = page.offset ? 1 : share(day)}{@const room = (wide * part) / (opening && !page.offset ? 1 + (page.days.length - 1) * (1 - pages.spread) : page.days.length)}
            <div class={["day", { today: day === today }]} data-day={day} style:flex-grow={part} style:opacity={part < 1 ? part : undefined}>
              {#if waits(day, day + 1)}{#each SHAPES[(parts(day).w + 6) % 7]! as [top, long] (top)}<i class="shape" style:top={`${top * HOUR + 1}px`} style:height={`${long * HOUR - 2}px`}></i>{/each}{/if}
              {#each list as one (one.event.key)}
                {@const h = (one.height / 60) * HOUR - 2}
                <div class="box" style:top={`${(one.top / 60) * HOUR + 1}px`} style:height={`${h}px`} style:left={`calc(${(one.column / one.columns) * 100}% + var(--left))`} style:width={`calc(${(one.span / one.columns) * 100}% - var(--left) - var(--right))`}>
                  <Event event={one.event} h24={settings.h24} open={open === one.event.key} height={h} join width={room * (one.span / one.columns)} place={mode === "day" || h > 90} onopen={() => told({ is: "open", key: one.event.key })} />
                </div>
              {/each}
              {#if day === today}<div class="nowline" style:top={`${(nowMinute / 60) * HOUR}px`}></div>{/if}
            </div>
          {/each}
        </div>
      {/each}
    </div>
  </div>
</div>
{#if more}
  {@const day = more.day}
  <Float from={() => more?.at.getBoundingClientRect()} label={`All day, ${dayName(day)}`} width={240} close={() => (more = null)}>
    <div class="all">{#each events(day, day + 1).filter(isLong) as event (event.key)}<div class="bar"><Event {event} h24={settings.h24} line time={false} onopen={() => { more = null; told({ is: "open", key: event.key }); }} /></div>{/each}</div>
  </Float>
{/if}

<style>
  @keyframes shape-in { from { opacity:0; } }
  .grid { position:absolute; inset:0; overflow:hidden auto; overflow-anchor:none; overscroll-behavior:none contain; scrollbar-width:none; --line:rgb(var(--lift-rgb) / 6%); --ground:var(--surface-1); }
  .head { position:sticky; top:0; z-index:20; display:grid; grid-template-columns:var(--hours) 1fr; background:var(--ground); }
  .head::after { content:""; position:absolute; inset:100% 0 auto; height:10px; background:linear-gradient(var(--ground), transparent); pointer-events:none; }
  .window { position:relative; min-width:0; overflow:clip; }
  .head .window { height:calc(38px + var(--lanes) * 24px + 6px); transition:height var(--timing-move-duration) var(--timing-ease); }
  .strip { position:absolute; inset:0; will-change:transform; } .head .strip { top:38px; }
  .names { position:absolute; inset:0 0 auto; display:flex; height:38px; will-change:transform; }
  .name { flex:1 1 0; min-width:0; display:grid; place-items:center; padding:0; border:0; background:none; color:var(--tone-tertiary); font-family:inherit; font-size:13px; font-weight:450; white-space:nowrap; cursor:pointer; }
  .name span { height:30px; padding:0 4px 0 8px; border-radius:9px; line-height:30px; transition:var(--key-motion); } .name b { display:inline-block; min-width:16px; padding:0 5px; border-radius:7px; color:var(--tone-primary); font-size:15px; font-weight:600; line-height:24px; font-variant-numeric:tabular-nums; }
  .name.past b { color:var(--tone-tertiary); }
  .name.today { color:var(--tone-strong); } .name.today b { margin-left:2px; background:var(--button-primary-fill); color:var(--button-primary-ink); }
  .name.chosen b { box-shadow:inset 0 0 0 1.5px rgb(var(--lift-rgb) / 34%); color:var(--tone-strong); }
  .name:hover span { box-shadow:inset 0 0 0 99px var(--key-step), var(--key-shadow); translate:0 var(--key-lift); color:var(--tone-strong); }
  .name.on span { background:var(--key-held); box-shadow:var(--key-held-shadow); translate:none; color:var(--tone-strong); } .name.on b { color:var(--tone-strong); } .name.on.today b { color:var(--button-primary-ink); }
  .one .name:not(.on, .today) b { color:var(--tone-tertiary); } .one .name.on span { background:rgb(var(--lift-rgb) / 11%); }
  .name:focus-visible { outline:0; } .name:focus-visible span { outline:1.5px solid var(--focus-ring); }
  .long { position:relative; display:grid; grid-auto-rows:24px; min-height:30px; }
  /* The ring round an open event needs 3px, and the page ends at its first and its last day. */
  .bar { min-width:0; height:22px; padding:0 2px 0 1px; } .bar.first { padding-left:3px; } .bar.last { padding-right:3px; }
  .more { height:22px; padding:0 7px; border:0; border-radius:6px; background:none; color:var(--tone-tertiary); font-family:inherit; font-size:12px; text-align:left; white-space:nowrap; cursor:pointer; }
  .all { display:grid; gap:3px; padding:8px; }

  .body { position:relative; display:grid; grid-template-columns:var(--hours) 1fr; }
  .hours { position:relative; }
  .hours span { position:absolute; right:10px; translate:0 -50%; color:var(--tone-tertiary); font-size:11px; line-height:14px; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .hours .now { color:var(--now-ink); font-weight:600; }
  .days { display:flex; background:repeating-linear-gradient(to bottom, transparent 0 calc(var(--hour) - 1px), var(--line) calc(var(--hour) - 1px) var(--hour)); }
  .day { --left:1px; --right:2px; position:relative; flex:1 1 0; min-width:0; } .day:first-child { --left:3px; } .day:last-child { --right:3px; }
  .day + .day { box-shadow:inset 1px 0 0 var(--line); } .opening .day { overflow:clip; }
  .day.today { background:rgb(var(--lift-rgb) / 2.5%); }
  .box { position:absolute; } .box:has(:global(.open)) { z-index:7; } .box:focus-within { z-index:8; }
  .shape { position:absolute; left:1px; right:2px; border-radius:6px; background:var(--skeleton-line); animation:shape-in var(--skeleton-fade) var(--timing-ease) backwards; }
  /* Above the events, and only in the day that is today. */
  .nowline { position:absolute; z-index:4; left:0; right:1px; height:2px; margin-top:-1px; background:var(--now); pointer-events:none; }
  .nowline::before { content:""; position:absolute; left:-3px; top:-3px; width:8px; height:8px; border-radius:50%; background:var(--now); }
</style>
