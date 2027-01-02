<script lang="ts">
  /** The calendar of Regular Staff, wherever it stands. It does not know who shows it. */
  import { onMount, tick, untrack } from "svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import DateField from "../../lib/dates/DateField.svelte";
  import { keyboardOverlay, registerEscapeCloser } from "../../lib/keyboard/layer.svelte";
  import { isTextBox } from "../../lib/keyboard/shortcuts";
  import { layerIsOpen } from "../../lib/pageSwipe/pageState";
  import Card from "./card/Card.svelte";
  import { createCalendarClock } from "./clock.svelte";
  import { dayOf, isWeekend, MONTHS, nameOf, numberOf, parts, short } from "./days";
  import type { GridSettings, GridTime, Told, View } from "./grid/events";
  import Grid from "./grid/Grid.svelte";
  import { daysOf, stepped } from "./grid/pages.svelte";
  import { calendarHome } from "./home";
  import Float from "./parts/Float.svelte";
  import Icon from "./parts/Icon.svelte";
  import { press } from "./parts/press";
  import type { CalendarPlace } from "./place";
  import { Weeks, type EventName } from "./weeks.svelte";

  let { size, start, calendars = null, onplace }: {
    /** `page` has the keys and fills its place. A block on a page and a card in chat come later. */
    size: "page";
    start: CalendarPlace;
    /** The calendars that show. Null takes those that the person shows. */
    calendars?: readonly string[] | null;
    /** Another view, day or event is open now. */
    onplace?: (place: CalendarPlace) => void;
  } = $props();

  const VIEWS: readonly { value: View; label: string }[] = [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "agenda", label: "Agenda" }];
  const KEYS: Record<string, () => void> = { d: () => setView("day"), w: () => setView("week"), m: () => setView("month"), a: () => setView("agenda"), t: goToday, y: () => (jump = true),
    ArrowLeft: () => step(-1), ArrowRight: () => step(1), p: () => step(-1), k: () => step(-1), n: () => step(1), j: () => step(1) };
  /** 07:45. Earlier hours are above. */
  const OPENS_AT = 465;

  const clock = createCalendarClock();
  const weeks = new Weeks(calendarHome(), clock, () => calendars, (key) => {
    const from = grid?.placeOf(key);
    if (from) void tick().then(() => grid?.comesFrom(key, from));
  });
  const now = $derived(weeks.now), today = $derived(dayOf(now));
  const settings = $derived<GridSettings>({ firstDay: clock.firstDay, h24: clock.h24, weekends: weeks.setup?.choices.shows_weekends ?? true });

  let view = $state(untrack(() => start.view)), day = $state(untrack(() => start.day ?? dayOf(weeks.now)));
  /** The day that the person pressed keeps a ring. */
  let ring = $state<number | null>(null);
  /** The view from which a day was opened. Escape goes back there. */
  let openedFrom = $state<View | null>(null);
  let grid = $state<Grid>(), room = $state(900), heading = $state<HTMLElement>(), root: HTMLElement, jump = $state(false);
  let free = $state<{ x: number; y: number } | null>(null), pinned = $state(false), missing = $state("");
  const card = $derived(weeks.card);

  const named = (m: number): string => room < 620 && MONTHS[m]!.length > 8 ? short(MONTHS[m]!) : MONTHS[m]!;
  const title = $derived.by((): [string, string] => {
    const days = daysOf(view, day, settings), a = parts(days[0]!), b = parts(days.at(-1)!);
    return a.m === b.m ? [named(a.m), String(a.y)] : [`${short(MONTHS[a.m]!)} – ${short(MONTHS[b.m]!)}`, String(b.y)];
  });

  function close(): void { weeks.close(); free = null; missing = ""; }
  /** The one day on which all views agree: the day that was pressed, or today, or the first day on the screen. */
  function focus(): number {
    const seen = daysOf(view, day, settings);
    return ring !== null && seen.includes(ring) ? ring : seen.includes(today) ? today : seen[0]!;
  }
  function setView(next: View, pressed?: number): void {
    close();
    const to = pressed ?? focus();
    if (next === view) return;
    if (view === "day" || pressed !== undefined) ring = to === today ? null : to;
    openedFrom = pressed === undefined ? null : view;
    day = to; view = next;
  }
  function go(to: number, mark = true): void {
    close();
    // A weekend that is hidden has no place in the week, so it opens as a day.
    if (view === "week" && !settings.weekends && isWeekend(to)) { setView("day", to); return; }
    ring = mark && to !== today ? to : null;
    day = to;
  }
  function goToday(): void { go(today, false); void tick().then(() => grid?.showNow()); }
  function step(by: -1 | 1): void { close(); ring = null; day = stepped(view, day, by, settings); }
  async function openEvent(name: EventName): Promise<void> {
    free = null; missing = "";
    const key = await weeks.open(name);
    if (key === "gone" || key === "not_read" || key === "failed") {
      missing = { gone: "This event is not there any more", not_read: "This event is not read yet", failed: "The event could not be read" }[key];
      return;
    }
    const there = weeks.dayOf(key);
    if (there === null) return;
    if (!daysOf(view, day, settings).includes(there) || view === "agenda") day = there;
    await tick();
    await grid?.showEvent(key);
  }
  /** An address, a notification or a link leads here. */
  export function goTo(place: CalendarPlace): void {
    close();
    if (place.view !== view) { view = place.view; openedFrom = null; }
    if (place.event) void openEvent(place.event); else go(place.day ?? today, false);
  }
  /** Shows a change at once and sends it. The key is the one of the card. */
  export function change(...wanted: Parameters<Weeks["change"]>): void { weeks.change(...wanted); }
  export function openKey(): string | null { return card?.key ?? null; }
  export function timeOf(key: string): GridTime | null { const event = card?.key === key ? card.on_grid : null; return event && { whole: event.whole, start: event.start, end: event.end }; }
  function told(what: Told): void {
    if (what.is === "open") { const name = weeks.nameOf(what.key); if (name && card?.key !== what.key) { free = null; void weeks.open(name); } }
    else if (what.is === "into_day") setView("day", what.day);
    else if (what.is === "out_of_day") setView("week");
    else if (what.is === "to_day") go(what.day);
    else if (what.is === "turned") { close(); ring = null; day = what.day; }
    else if (what.is === "scrolled") day = what.day;
    else if (what.is === "goes") weeks.change(what.key, { time: what.to });
  }
  onMount(() => {
    calendarHome().opened();
    if (start.event) void openEvent(start.event);
    return registerEscapeCloser(() => {
      if (card) close();
      else if (view === "day" && openedFrom) setView(openedFrom);
      else return false;
      return true;
    });
  });
  $effect(() => {
    const place = { view, day, event: card && { event_id: card.event.event_id, day: card.event.day } };
    untrack(() => onplace?.(place));
  });

  /** The button is down at once, and the next view comes a moment later: a large month takes time to draw. */
  let soon = $state<View | null>(null);
  function turn(next: View): void { soon = next; requestAnimationFrame(() => setTimeout(() => { if (soon === next) { soon = null; setView(next); } })); }
  function keys(event: KeyboardEvent): void {
    if (size !== "page" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || keyboardOverlay.open || isTextBox(event.target)) return;
    const arrow = event.key.startsWith("Arrow"), target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[role=menu], [role=listbox], [role=grid], [inert]") || layerIsOpen()) return;
    const run = KEYS[arrow ? event.key : event.key.toLowerCase()];
    if (!run) return;
    event.preventDefault();
    if (!event.repeat || arrow) run();
  }
  function grab(event: PointerEvent): void {
    const box = (event.currentTarget as HTMLElement).closest("[popover]")!.getBoundingClientRect(), x = box.left - event.clientX, y = box.top - event.clientY;
    const move = (next: PointerEvent) => { free = { x: next.clientX + x, y: next.clientY + y }; };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); };
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  }
</script>

<svelte:window onkeydown={keys} />

{#snippet eventCard(docked: boolean)}{#if card}{#key card.key}<Card shown={card} h24={settings.h24} {docked} ongrab={grab} onpin={() => { pinned = !docked; free = null; }} onclose={close}
  onagain={() => weeks.tryAgain(card.key)} onforget={() => weeks.forget(card.key)} />{/key}{/if}{/snippet}

<div class="calendar" bind:this={root} data-calendar data-zone={clock.zone}>
  <div class="main" bind:clientWidth={room}>
    <header>
      <button type="button" class="title" bind:this={heading} aria-haspopup="dialog" aria-expanded={jump} title="Go to a date" onclick={() => (jump = !jump)}><b>{title[0]}</b> <span>{title[1]}</span></button>
      <!-- Events that are here already stay, and the next read comes by itself. -->
      {#if missing}<p class="state" role="status">{missing}<button type="button" class="button button--ghost" onclick={() => (missing = "")}>Close</button></p>
      {:else if weeks.failed && weeks.waits(day, day + 1)}<p class="state" role="status">Your events could not be read<button type="button" class="button button--secondary" onclick={() => weeks.again()}>Try again</button></p>{/if}
      <div class="tools">
        <button type="button" class="button button--ghost" {@attach press(goToday)}>Today</button>
        <span class="arrows"><button type="button" class="sign" aria-label="Before" title="Before" {@attach press(() => step(-1))}><Icon name="left" /></button><button type="button" class="sign" aria-label="After" title="After" {@attach press(() => step(1))}><Icon name="right" /></button></span>
        <!-- The bar folds when the name of the month would go under a button. -->
        {#if room < 720}<ChoiceMenu label="View" variant="ghost" caret={false} options={VIEWS} value={soon ?? view} onchange={turn} />
        {:else}<span class="segmented" role="group" aria-label="View">{#each VIEWS as one (one.value)}<button type="button" class="segmented-option" aria-pressed={one.value === (soon ?? view)} {@attach press(() => turn(one.value))}>{one.label}</button>{/each}</span>{/if}
      </div>
    </header>
    <div class="area"><Grid bind:this={grid} {view} {day} {now} events={(from, until) => weeks.events(from, until)} waits={(from, until) => weeks.waits(from, until)} {settings} {ring} open={card?.key ?? null} opensAt={OPENS_AT} ontold={told}
      onrange={(from, until) => untrack(() => weeks.show(from, until))} /></div>
  </div>
  {#if pinned && card}<aside aria-label="Event">{@render eventCard(true)}</aside>{/if}
</div>
{#if jump}<Float from={() => heading?.getBoundingClientRect()} label="Go to a date" width={252} close={() => (jump = false)}>
  <DateField value={{ day: nameOf(day), time: null }} marks={(first, last) => weeks.daysWithEvents(numberOf(first), numberOf(last) + 1).map(nameOf)} onpick={(picked) => { jump = false; go(numberOf(picked.day)); }} /></Float>{/if}
{#if card && !pinned}{#key card.key}<Float from={() => grid?.placeOf(card.key)} edge={() => root.getBoundingClientRect().left} side="beside" at={free} width={324} label={card.on_grid.title} {close}>{@render eventCard(false)}</Float>{/key}{/if}

<style>
  /* The line of now has the color of the calendar in the dock. */
  .calendar, .calendar ~ :global(.float) { --now:#e5383b; --now-ink:#ff6a66; --mix-ground:#1b1a18; --mix-ink:#fff; }
  :global(:root[data-theme="light"]) :is(.calendar, .calendar ~ :global(.float)) { --now:#d8262c; --now-ink:#c21f25; --mix-ground:#fff; --mix-ink:#000; }
  .calendar { position:absolute; inset:0; display:flex; overflow:hidden; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-body); user-select:none; -webkit-user-select:none; }
  .main { position:relative; flex:1; min-width:0; display:flex; flex-direction:column; }
  header { flex:none; display:flex; align-items:center; gap:12px; height:56px; padding:0 14px 0 12px; }
  /* The top of the window in the Mac app moves the window. */
  header :global(button) { -webkit-app-region:no-drag; } :global(.board-workspace-shell--rail-hidden) header { padding-left:calc(var(--stage-chip-width) + 4px); }
  .title { flex:none; margin:0; padding:4px 8px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-tertiary); font-family:inherit; font-size:20px; font-weight:450; line-height:26px; letter-spacing:-.012em; white-space:nowrap; cursor:pointer; transition:var(--key-motion); } .title b { color:var(--tone-strong); font-weight:600; } .title:hover { box-shadow:inset 0 0 0 99px var(--key-step); } .title[aria-expanded="true"] { background:var(--key-held); }
  header :global(:is(.segmented-option[aria-pressed="true"], .button:active)) { transition-duration:0s; }
  .tools { flex:1; min-width:0; display:flex; align-items:center; justify-content:flex-end; gap:6px; } .arrows { display:flex; margin-right:4px; } .arrows .sign { width:28px; }
  .area { position:relative; flex:1; min-height:0; }
  aside { flex:0 0 288px; min-width:0; box-sizing:border-box; padding:7px 12px 8px 8px; overflow:hidden; }
  .state { min-width:0; display:flex; align-items:center; gap:8px; margin:0; color:var(--tone-strong); font-size:13.5px; } .state .button { flex:none; height:28px; font-size:13px; }
  /* A quiet square button with one sign. */
  .calendar :global(.sign), .calendar ~ :global(.float .sign) { position:relative; flex:none; display:grid; place-items:center; width:30px; height:30px; padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; transition:var(--key-motion); }
  .calendar :global(.sign svg), .calendar ~ :global(.float .sign svg) { width:16px; height:16px; }
  .calendar :global(.sign:is(:active, [aria-expanded="true"], [aria-pressed="true"])), .calendar ~ :global(.float .sign:is(:active, [aria-expanded="true"], [aria-pressed="true"])) { background:var(--key-held); box-shadow:var(--key-held-shadow); color:var(--tone-strong); translate:none; }
  .calendar :global(.sign:focus-visible), .calendar ~ :global(.float .sign:focus-visible) { outline:1.5px solid var(--focus-ring); outline-offset:2px; }
</style>
