<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { turnInPlace } from "../../../lib/pageSwipe/turnInPlace";
  import { ease, TIMINGS } from "../../../lib/motion/timings";
  import { DAY, dateWords, dayOf, MONTHS, parts, WEEKDAYS } from "../days";
  import EventLine from "./EventLine.svelte";
  import type { GridEvent, GridSettings, Told } from "./events";
  import NowLine from "./NowLine.svelte";
  import { stepped, still } from "./pages.svelte";

  let { day, events, waits, settings, now, ring, open, told, onrange }: {
    day: number; events: (from: number, until: number) => GridEvent[]; waits: (from: number, until: number) => boolean; settings: GridSettings;
    now: number; ring: number | null; open: string | null; told: (what: Told) => void;
    /** The list needs the events of these days. */
    onrange: (from: number, until: number) => void;
  } = $props();

  /** The list grows by so many days, and looks so many times for the next event before it says that none came. */
  const GROWS = 28, LOOKS = 13;
  /** More days than this leave the list at its far end, so that it stays light however far a person scrolls. */
  const KEPT = 160;
  let scroller = $state<HTMLDivElement>(), width = $state(900);
  let from = $state(untrack(() => day) - 21), until = $state(untrack(() => day) + 45);
  const today = $derived(dayOf(now)), compact = $derived(width < 560);
  $effect(() => onrange(from, until));

  interface AgendaDay { day: number; /** The first day of a month in the list. */ month: string; list: GridEvent[]; place: string; loads: boolean }
  /** Only days with something on them. Today is always there, and so is a day that the person pressed. */
  const days = $derived.by((): AgendaDay[] => {
    const all = events(from, until), found: AgendaDay[] = [], starts = new Map<number, GridEvent[]>(), places = new Map<number, string>();
    for (const event of all) {
      // Where a person works that day is no event. It stands beside the name of the day.
      if (event.workplace) { for (let one = Math.max(from, dayOf(event.start)); one < until && one * DAY < event.end; one++) places.set(one, event.title); continue; }
      const first = dayOf(event.start);
      // What takes days stands on its first day, and today while it runs.
      for (const one of first < today && event.start < today * DAY && event.end > today * DAY ? [first, today] : [first]) starts.set(one, [...starts.get(one) ?? [], event]);
    }
    for (let one = from; one < until; one++) {
      const list = starts.get(one) ?? [], loads = waits(one, one + 1);
      if (!list.length && one !== today && one !== ring && !loads) continue;
      const before = found.at(-1);
      found.push({ day: one, list, loads, place: places.get(one) ?? "", month: before && parts(before.day).m !== parts(one).m ? MONTHS[parts(one).m]! : "" });
    }
    return found;
  });
  const nextOf = (list: GridEvent[]): number => { const at = list.findIndex((event) => !event.whole && event.startsIn > 0); return at < 0 ? list.length : at; };
  const dayWords = (one: number): string => one === today ? "Today" : one === today + 1 ? "Tomorrow" : one === today - 1 ? "Yesterday" : WEEKDAYS[parts(one).w]!;
  const yearOf = (one: number): string => parts(one).y === parts(today).y ? "" : ` ${parts(one).y}`;

  // The day at the top is the day of the calendar: the title follows the scroll.
  let seen = untrack(() => day), moving = false, growing = false, frame = 0;
  const nodes = () => [...scroller!.querySelectorAll<HTMLElement>("[data-day]")];
  const nodeOf = (one: number) => nodes().find((node) => Number(node.dataset.day) >= one) ?? nodes().at(-1);
  function read(): void {
    if (moving || !scroller) return;
    const top = scroller.scrollTop, first = nodes().find((node) => node.offsetTop + node.offsetHeight > top + 12);
    const one = first && Number(first.dataset.day);
    if (one === undefined || one === seen) return;
    seen = one;
    told({ is: "scrolled", day: one });
  }
  const loaded = async (first: number, last: number) => { while (scroller && waits(first, last)) await new Promise<void>((done) => setTimeout(done, 100)); };

  /** Empty months went by, and the list says so until the person goes on. */
  let quiet = $state({ above: false, below: false });
  async function growBelow(): Promise<void> {
    if (growing || !scroller) return;
    growing = true; quiet.below = false;
    const count = days.length;
    for (let look = 0; look < LOOKS && scroller; look++) {
      until += GROWS; await tick(); await loaded(until - GROWS, until); await tick();
      if (days.length > count && scroller.scrollHeight - scroller.scrollTop > scroller.clientHeight * 2.5) break;
    }
    quiet.below = days.length === count;
    if (days.length > KEPT) from = days.at(-KEPT)!.day;
    growing = false;
  }
  async function growAbove(): Promise<void> {
    if (growing || !scroller) return;
    growing = true; quiet.above = false;
    const count = days.length;
    for (let look = 0; look < LOOKS && scroller; look++) {
      from -= GROWS; await tick(); await loaded(from, from + GROWS);
      if (days.length > count) break;
    }
    quiet.above = days.length === count;
    if (days.length > KEPT) until = days[KEPT]!.day;
    growing = false;
  }
  // Days that come in or leave above push nothing away, and neither do events that come after their day.
  let held: { node: HTMLElement; top: number } | null = null;
  $effect.pre(() => { void days; if (!scroller || moving) return; const node = nodes().find((one) => one.offsetTop + one.offsetHeight > scroller!.scrollTop); held = node ? { node, top: node.offsetTop } : null; });
  $effect(() => { void days; if (held?.node.isConnected && scroller && held.node.offsetTop !== held.top) scroller.scrollTop += held.node.offsetTop - held.top; held = null; });

  async function roll(one: number): Promise<void> {
    cancelAnimationFrame(frame); moving = true;
    if (one < from || one >= until) { from = one - 21; until = one + 45; quiet = { above: false, below: false }; }
    else { if (one < from + 7) from = one - 21; if (one > until - 21) until = one + 45; }
    await tick(); await loaded(from, until); await tick();
    const node = scroller && nodeOf(one), box = scroller;
    if (!node || !box) { moving = false; return; }
    const last = Math.min(node.offsetTop, box.scrollHeight - box.clientHeight), far = box.clientHeight;
    const done = () => { box.scrollTop = last; moving = false; void edges(); };
    if (still()) return done();
    // A long way looks like one page.
    if (Math.abs(last - box.scrollTop) > far) box.scrollTop = last - Math.sign(last - box.scrollTop) * far;
    const first = box.scrollTop, began = performance.now();
    const step = (at: number) => { const p = Math.max(0, at - began) / (TIMINGS.move.duration * 1000); if (p >= 1) return done(); box.scrollTop = first + (last - first) * ease(p); frame = requestAnimationFrame(step); };
    frame = requestAnimationFrame(step);
  }
  $effect(() => { const one = day; if (one === seen) return; seen = one; void roll(one); });
  export const showNow = (): void => { seen = today; void roll(today); };
  onMount(() => {
    // The list can be too short at first, so the place counts only when it is filled.
    const first = seen, place = () => { const node = scroller && nodeOf(first); if (node) scroller!.scrollTop = node.offsetTop; };
    moving = true; place();
    void loaded(from, until).then(tick).then(() => { place(); moving = false; return edges(); });
    return () => cancelAnimationFrame(frame);
  });
  async function edges(): Promise<void> {
    if (!scroller || moving || growing) return;
    if (!quiet.below && scroller.scrollTop + scroller.clientHeight * 2 > scroller.scrollHeight) await growBelow();
    else if (!quiet.above && scroller.scrollTop < 200) await growAbove();
  }
  function scrolled(): void { read(); void edges(); }
  function stop(): void { if (moving) { cancelAnimationFrame(frame); moving = false; } }
  /** A swipe that turned the week still runs on sideways, and must not stop the way there. */
  function wheeled(event: WheelEvent): void { if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) stop(); }
  /** The list has no page that slides, and two fingers still turn a week. */
  const sideways = (node: HTMLElement) => turnInPlace(node, { begin: () => {}, travel: () => {}, end: (to) => { if (to) told({ is: "turned", day: stepped("agenda", day, to, settings) }); } });
</script>

<div class="agenda" class:compact bind:this={scroller} bind:clientWidth={width} {@attach sideways} onscroll={scrolled} onwheel={wheeled} onpointerdown={stop} role="presentation">
  <div class="list">
    {#if quiet.above}<button type="button" class="further" onclick={growAbove}>Nothing since {dateWords(from)}{yearOf(from)}. Look further back</button>{/if}
    {#each days as { day: one, list, month, place, loads } (one)}{@const next = one === today ? nextOf(list) : -1}
      <section class={{ today: one === today, past: one < today }} data-day={one}>
        {#if month}<h3>{month}{yearOf(one)}</h3>{/if}
        <div class="when"><p><b>{dayWords(one)}</b><span>{dateWords(one)}{#if place}, {place}{/if}</span></p></div>
        <div class="rows">
          {#if loads && !list.length}{#each { length: 1 + one % 3 } as _, line (line)}<p class="shape"><i></i><i style:width={`${30 + (one * 17 + line * 23) % 30}%`}></i></p>{/each}
          {:else}{#each list as event, index (event.key)}{#if index && index === next}<NowLine />{/if}<EventLine {event} h24={settings.h24} open={open === event.key} ends={!compact} onopen={() => told({ is: "open", key: event.key })} />{:else}<p class="nothing">{one === today ? "Nothing today" : "Nothing on this day"}</p>{/each}{/if}
        </div>
      </section>
    {/each}
    {#if quiet.below}<button type="button" class="further" onclick={growBelow}>Nothing until {dateWords(until)}{yearOf(until)}. Look further</button>{/if}
  </div>
</div>

<style>
  .agenda { position:absolute; inset:0; overflow:hidden auto; overflow-anchor:none; overscroll-behavior:none contain; scrollbar-width:none; --ground:var(--surface-1); }
  .list { max-width:760px; margin:0 auto; padding:0 20px 60vh; }
  section { display:grid; grid-template-columns:136px minmax(0, 1fr); padding:12px 0; } section + section { box-shadow:inset 0 1px 0 rgb(var(--lift-rgb) / 7%); } section:has(h3) { box-shadow:none; }
  h3 { grid-column:1 / -1; margin:28px 0 12px; padding-left:8px; color:var(--tone-strong); font-size:18px; font-weight:600; line-height:24px; letter-spacing:-.01em; }
  .when p { position:sticky; top:0; z-index:1; display:grid; margin:0; padding:8px 0 8px 8px; background:var(--ground); white-space:nowrap; }
  .when b { color:var(--tone-strong); font-size:14px; font-weight:600; line-height:20px; } .when span { overflow:hidden; color:var(--tone-tertiary); font-size:12.5px; line-height:18px; text-overflow:ellipsis; }
  .today .when b { color:var(--now-ink); } .past .when b { color:var(--tone-tertiary); }
  .nothing { margin:0; padding:0 10px; color:var(--tone-tertiary); font-size:14px; line-height:36px; }
  .further { display:block; width:100%; margin:12px 0; padding:8px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-tertiary); font-family:inherit; font-size:13px; text-align:left; cursor:pointer; }
  .shape { display:flex; align-items:center; gap:22px; height:36px; margin:0; padding:0 10px; animation:shape-in var(--skeleton-fade) var(--timing-ease) backwards; } .shape i { width:76px; height:10px; border-radius:var(--radius-sm); background:var(--skeleton-line); } @keyframes shape-in { from { opacity:0; } }
  .compact .list { padding-inline:8px; } .compact section { grid-template-columns:104px minmax(0, 1fr); } .compact .shape i:first-child { width:34px; }
</style>
