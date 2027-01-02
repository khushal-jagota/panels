<script lang="ts">
  import { tick } from "svelte";
  import { addDays, addMonths, monthName, sayDate, startOfMonth, startOfWeek, weekdayNames, type Day } from "../../../../server/shared/dates.ts";
  import { createDateSettings } from "./dateSettings.svelte";

  let { day, chosen = day, shown = [], marks, onpick, onstand }: {
    /** The month of this day shows. */
    day: Day;
    /** The day with a ring. */
    chosen?: Day | null;
    /** Days that stand together on a band, such as the week that a calendar shows. */
    shown?: readonly Day[];
    /** Which days from `first` to `last` have a mark. */
    marks?: (first: Day, last: Day) => Iterable<Day>;
    onpick: (day: Day) => void;
    /** The day that has the focus. Null when the focus leaves the days. */
    onstand?: (day: Day | null) => void;
  } = $props();

  const settings = createDateSettings();
  const today = $derived(settings.now.day);
  /** Where the keys stand. Its month shows. */
  let at = $derived(day);
  const first = $derived(startOfWeek(startOfMonth(at), settings.chosen.first_day));
  const weeks = $derived(Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, index) => addDays(first, week * 7 + index))));
  const marked = $derived(new Set(marks?.(first, addDays(first, 41))));
  let grid: HTMLElement;

  const MOVES: Record<string, (from: Day) => Day> = {
    ArrowLeft: (from) => addDays(from, -1),
    ArrowRight: (from) => addDays(from, 1),
    ArrowUp: (from) => addDays(from, -7),
    ArrowDown: (from) => addDays(from, 7),
    Home: (from) => startOfWeek(from, settings.chosen.first_day),
    End: (from) => addDays(startOfWeek(from, settings.chosen.first_day), 6),
    PageUp: (from) => addMonths(from, -1),
    PageDown: (from) => addMonths(from, 1),
  };
  /** Shows the month of `day` again, after a person looked at others. */
  export function goBack(): void { at = day; }
  export function focus(): void { grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus(); }
  async function keys(event: KeyboardEvent): Promise<void> {
    // The page has its own keys for Enter and the arrows.
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
    const move = MOVES[event.key];
    if (!move || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    at = event.shiftKey && event.key.startsWith("Page") ? addMonths(at, event.key === "PageUp" ? -12 : 12) : move(at);
    await tick();
    focus();
  }
</script>

<div class="small-month">
  <div class="top">
    <b aria-live="polite">{monthName(at)} <span>{at.slice(0, 4)}</span></b>
    <button type="button" class="turn" aria-label="Month before" onclick={() => (at = addMonths(at, -1))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6 8.5 12l6 6" /></svg></button>
    <button type="button" class="turn" aria-label="Month after" onclick={() => (at = addMonths(at, 1))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6 6 6-6 6" /></svg></button>
  </div>
  <div class="days" role="grid" tabindex="-1" aria-label="{monthName(at)} {at.slice(0, 4)}" bind:this={grid} onkeydown={keys} onfocusout={() => onstand?.(null)}>
    <div role="row">{#each weekdayNames(settings.chosen.first_day) as name (name)}<i role="columnheader" aria-label={name}>{name[0]}</i>{/each}</div>
    {#each weeks as week (week[0])}
      <div role="row">
        {#each week as one, index (one)}
          <button type="button" role="gridcell" tabindex={one === at ? 0 : -1} aria-label={`${sayDate({ day: one, time: null }, today, 24)}${marked.has(one) ? ", marked" : ""}`}
            aria-selected={one === chosen} aria-current={one === today ? "date" : undefined}
            class={{ other: one.slice(0, 7) !== at.slice(0, 7), today: one === today, chosen: one === chosen && one !== today, in: shown.length > 1 && shown.includes(one), first: index === 0 || one === shown[0], last: index === 6 || one === shown.at(-1) }}
            onfocus={() => onstand?.(one)} onclick={() => { at = one; onpick(one); }}><span>{Number(one.slice(8))}</span>{#if marked.has(one)}<em></em>{/if}</button>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .small-month { width: 100%; }
  .top { display: flex; align-items: center; height: 30px; margin-bottom: 4px; }
  b { flex: 1; padding-left: 8px; color: var(--tone-strong); font-size: 13px; font-weight: 600; }
  b span { color: var(--tone-tertiary); font-weight: 450; }
  .turn { flex: none; display: grid; place-items: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--radius-md); background: transparent; color: var(--tone-secondary); cursor: pointer; transition: var(--key-motion); }
  .turn svg { box-sizing: content-box; width: 14px; height: 14px; padding: 5px; border-radius: 7px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .turn:hover { box-shadow: inset 0 0 0 99px var(--key-step), var(--key-shadow); color: var(--tone-strong); translate: 0 var(--key-lift); }
  .turn:active { background: var(--key-held); box-shadow: var(--key-held-shadow); color: var(--tone-strong); translate: none; }
  .days { display: grid; grid-template-columns: repeat(7, 1fr); row-gap: 2px; outline: 0; }
  .days > div { display: contents; }
  i { color: var(--tone-tertiary); font-size: 11px; font-style: normal; line-height: 20px; text-align: center; }
  .days button { position: relative; height: 28px; padding: 0; border: 0; background: none; color: var(--tone-primary); font-family: inherit; font-size: 12.5px; font-variant-numeric: tabular-nums; cursor: pointer; }
  .days button span { display: grid; place-items: center; width: 24px; height: 24px; margin: 0 auto; border-radius: 7px; }
  .days button.in { background: rgb(var(--lift-rgb) / 5%); }
  .in.first { border-radius: 8px 0 0 8px; }
  .in.last { border-radius: 0 8px 8px 0; }
  .in.first.last { border-radius: 8px; }
  .days button:hover span { background: rgb(var(--lift-rgb) / 9%); }
  .days button.other { color: var(--tone-faint); }
  .chosen span { box-shadow: inset 0 0 0 1.5px rgb(var(--lift-rgb) / 34%); }
  .days button.today span { background: var(--button-primary-fill); color: var(--button-primary-ink); font-weight: 600; }
  em { position: absolute; left: 50%; bottom: 3px; width: 3px; height: 3px; margin-left: -1.5px; border-radius: 50%; background: var(--tone-tertiary); }
  .today em { bottom: 4px; background: var(--button-primary-ink); }
  button:focus-visible { outline: 0; }
  .turn:focus-visible svg, .days button:focus-visible span { outline: var(--focus-width) solid var(--focus-ring); }
</style>
