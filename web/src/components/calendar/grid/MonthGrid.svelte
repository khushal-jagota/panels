<script lang="ts">
  import { turnInPlace } from "../../../lib/pageSwipe/turnInPlace";
  import Float from "../parts/Float.svelte";
  import { press } from "../parts/press";
  import { dayLong, dayOf, MONTHS, parts, short, WEEKDAYS } from "../days";
  import Event from "./Event.svelte";
  import type { GridEvent, GridSettings, Told } from "./events";
  import { isLong, placeBars } from "./layout";
  import { monthWeeks, type Pages } from "./pages.svelte";

  let { pages, events, waits, settings, now, ring, open, told }: {
    pages: Pages; events: (from: number, until: number) => GridEvent[]; waits: (from: number, until: number) => boolean; settings: GridSettings;
    now: number; ring: number | null; open: string | null; told: (what: Told) => void;
  } = $props();
  const LANE = 23;
  let height = $state(600), width = $state(900);
  const today = $derived(dayOf(now));
  /** While this view goes away, the pages beside it belong to the next one. */
  const offsets = $derived(pages.view === "month" ? pages.offsets : [0]);
  const view = $derived(offsets.map((offset) => {
    const day = pages.at(offset, "month"), weeks = monthWeeks(day, settings), room = Math.max(1, Math.floor((height / weeks.length - 30) / LANE));
    return { offset, room, name: day - parts(day).d, weeks: weeks.map((week) => {
      const list = events(week.days[0]!, week.days.at(-1)! + 1), bars = placeBars(list.filter(isLong), week.days);
      // Whole days come first, and then the day in its order.
      const each = week.days.map((one, index) => {
        const taken = new Set(bars.filter((bar) => bar.from <= index && bar.to >= index).map((bar) => bar.lane));
        const timed = list.filter((event) => !isLong(event) && dayOf(event.start) === one).sort((a, b) => a.start - b.start).map((event) => { let lane = 0; while (taken.has(lane)) lane++; taken.add(lane); return { event, lane }; });
        const cut = Math.max(0, ...[...taken].map((lane) => lane + 1)) > room;
        return { timed: timed.filter((found) => !cut || found.lane < room - 1), hidden: cut ? [...taken].filter((lane) => lane >= room - 1).length : 0, cut };
      });
      return { ...week, each, bars: bars.filter((bar) => bar.lane < room && !(bar.lane === room - 1 && each.slice(bar.from, bar.to + 1).some((found) => found.cut))) };
    }) };
  }));
  const names = $derived(view[offsets.indexOf(0)]!.weeks[0]!.days);
  const isNow = (index: number) => view.find((page) => !page.offset)!.weeks.some((week) => week.days[index] === today);
  let more = $state<{ day: number; at: HTMLElement } | null>(null);
  const opens = (key: string) => () => told({ is: "open", key });
  const sideways = (node: HTMLElement) => turnInPlace(node, {
    begin: () => { more = null; return pages.take(); },
    travel: (place) => pages.drag(place),
    end: (to) => { const day = pages.release(to); if (to) told({ is: "turned", day }); },
  });
</script>

<div class="month" {@attach sideways}>
  <div class="names">{#each names as day, index (parts(day).w)}<span class:now={isNow(index)}>{short(WEEKDAYS[parts(day).w]!)}</span>{/each}</div>
  <div class="window" bind:clientHeight={height} bind:clientWidth={width}>
    {#each view as page (page.name)}
      <div class="strip" data-page={page.offset} style:transform={`translateX(${(page.offset - pages.shift) * 100}%)`} inert={page.offset !== 0 && page.offset !== pages.coming}>
        {#each page.weeks as week (week.days[0])}
          <div class="week" style:--count={week.days.length}>
            {#each week.days as day, index (day)}{@const p = parts(day)}
              <div class={["cell", { today: day === today, other: p.m !== week.month, mark: day === ring }]} style:grid-column={index + 1}>
                <button type="button" class="date" {@attach press(() => told({ is: "into_day", day }))} aria-label={dayLong(day)} title={dayLong(day)}><span>{p.d}{#if p.d === 1}&nbsp;{short(MONTHS[p.m]!)}{/if}</span></button>
              </div>
            {/each}
            {#each week.days as day, index (day)}{#if waits(day, day + 1)}{#each { length: day * 7 % 4 } as _, lane (lane)}<i class="shape" style:grid-column={`${index + 1} / ${index + 2}`} style:top={`${32 + lane * LANE}px`} style:width={`${88 - (day * 13 + lane * 31) % 40}%`}></i>{/each}{/if}{/each}
            {#each week.bars as bar (bar.event.key)}
              <div class="bar" style:grid-column={`${bar.from + 1} / ${bar.to + 2}`} style:top={`${30 + bar.lane * LANE}px`}>
                <Event event={bar.event} h24={settings.h24} open={open === bar.event.key} line time={false} before={bar.before} after={bar.after} onopen={opens(bar.event.key)} /></div>
            {/each}
            {#each week.each as one, index (index)}
              {#each one.timed as { event, lane } (event.key)}
                <div class="bar" style:grid-column={`${index + 1} / ${index + 2}`} style:top={`${30 + lane * LANE}px`}>
                  <Event {event} h24={settings.h24} open={open === event.key} line dot time={width > 1040} onopen={opens(event.key)} /></div>
              {/each}
              {#if one.hidden}<button type="button" class="more" style:grid-column={`${index + 1} / ${index + 2}`} style:top={`${30 + (page.room - 1) * LANE}px`} aria-haspopup="dialog" aria-expanded={more?.day === week.days[index]} onclick={(event) => (more = { day: week.days[index]!, at: event.currentTarget })}>+{one.hidden} more</button>{/if}
            {/each}
          </div>
        {/each}
      </div>
    {/each}
  </div>
</div>
{#if more}
  {@const day = more.day}
  <Float from={() => more?.at.getBoundingClientRect()} label={dayLong(day)} width={260} close={() => (more = null)}>
    <div class="all"><p>{dayLong(day)}</p>{#each events(day, day + 1) as event (event.key)}<div class="row"><Event {event} h24={settings.h24} line dot onopen={() => { more = null; told({ is: "open", key: event.key }); }} /></div>{/each}</div>
  </Float>
{/if}

<style>
  .month { position:absolute; inset:0; display:flex; flex-direction:column; overflow:hidden; overscroll-behavior:none; --line:rgb(var(--lift-rgb) / 7%); }
  .names { flex:none; display:flex; height:32px; }
  .names span { flex:1 1 0; padding-left:10px; color:var(--tone-tertiary); font-size:12.5px; font-weight:450; line-height:28px; } .names .now { color:var(--tone-strong); }
  .window { position:relative; flex:1; min-height:0; overflow:clip; }
  .strip { position:absolute; inset:0; display:flex; flex-direction:column; will-change:transform; }
  .week { position:relative; flex:1 1 0; min-height:0; display:grid; grid-template-columns:repeat(var(--count), minmax(0, 1fr)); grid-template-rows:100%; box-shadow:inset 0 1px 0 var(--line); }
  .cell { grid-row:1; min-width:0; } .cell + .cell { box-shadow:inset 1px 0 0 var(--line); } .cell.today { background:rgb(var(--lift-rgb) / 2.5%); }
  /* The whole top line of a day opens it. */
  .date { display:block; width:100%; height:29px; padding:4px 0 0 5px; border:0; background:none; color:var(--tone-primary); font-family:inherit; font-size:13px; font-weight:500; text-align:left; font-variant-numeric:tabular-nums; cursor:pointer; outline:0; }
  .date span { display:inline-block; box-sizing:border-box; min-width:22px; height:22px; padding:0 5px; border-radius:7px; line-height:22px; text-align:center; transition:var(--key-motion); }
  .date:hover span { box-shadow:inset 0 0 0 99px var(--key-step), var(--key-shadow); translate:0 var(--key-lift); color:var(--tone-strong); } .date:focus-visible span { outline:1.5px solid var(--focus-ring); } .other .date { color:var(--tone-faint); }
  .mark .date span { box-shadow:inset 0 0 0 1.5px rgb(var(--lift-rgb) / 34%); color:var(--tone-strong); } .today .date span { background:var(--button-primary-fill); box-shadow:none; color:var(--button-primary-ink); font-weight:600; }
  .bar { position:absolute; z-index:2; left:0; right:0; height:21px; padding:0 3px; box-sizing:border-box; } .bar:has(:global(.open)) { z-index:5; }
  .shape { position:absolute; left:5px; height:12px; border-radius:var(--radius-sm); background:var(--skeleton-line); animation:shape-in var(--skeleton-fade) var(--timing-ease) backwards; } @keyframes shape-in { from { opacity:0; } }
  .more { position:absolute; left:3px; height:21px; padding:0 6px; border:0; border-radius:6px; background:none; color:var(--tone-tertiary); font-family:inherit; font-size:12px; white-space:nowrap; cursor:pointer; }
  .all { display:grid; gap:2px; padding:10px 8px 8px; } .all p { margin:0 6px 6px; color:var(--tone-strong); font-size:13px; font-weight:600; } .row { height:24px; }
</style>
