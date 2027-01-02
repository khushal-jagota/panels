<script lang="ts">
  import { readDate, sayDate, type Day, type Moment } from "../../../../server/shared/dates.ts";
  import { createDateSettings } from "./dateSettings.svelte";
  import SmallMonth from "./SmallMonth.svelte";

  let { value, time = false, marks, onpick }: {
    value: Moment | null;
    /** The place takes a time too. Without it, a time in the words is left out. */
    time?: boolean;
    marks?: (first: Day, last: Day) => Iterable<Day>;
    onpick: (moment: Moment) => void;
  } = $props();

  const settings = createDateSettings();
  let words = $state("");
  let month: SmallMonth;
  const read = $derived(readDate(words, settings.now, time ? "moment" : "day"));
  const meant = $derived(words.trim() ? read : value);
  const day = $derived((read ?? value)?.day ?? null);
  const say = (moment: Moment) => sayDate(moment, settings.now.day, settings.chosen.hours);

  function pick(moment: Moment): void {
    words = "";
    onpick({ day: moment.day, time: moment.time });
  }
  function keys(event: KeyboardEvent): void {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Enter" && read) { event.preventDefault(); pick(read); }
    if (event.key === "ArrowDown") { event.preventDefault(); month.focus(); }
  }
  const focused = (node: HTMLInputElement) => { queueMicrotask(() => node.focus({ preventScroll: true })); };
</script>

<div class="date-field">
  <input placeholder={time ? "Date, such as 3 March at 1" : "Date, such as 3 March"} aria-label={time ? "Date and time" : "Date"} autocomplete="off" spellcheck="false"
    {@attach focused} bind:value={words} onkeydown={keys}>
  <p class:meant={words.trim() && read} role="status">{meant ? say(meant) : words.trim() ? "No date yet" : "No date"}{#if read?.guessed}<small>{read.guessed === "day" ? "the day is a guess" : "the time is a guess"}</small>{:else if read?.rest}<small>without “{read.rest}”</small>{/if}</p>
  <SmallMonth bind:this={month} day={day ?? settings.now.day} chosen={day} {marks} onpick={(one) => pick({ day: one, time: time ? (read ?? value)?.time ?? null : null })} />
</div>

<style>
  .date-field { padding: 10px; }
  input { box-sizing: border-box; width: 100%; height: 32px; margin: 0; padding: 0 10px; border: 0; border-radius: var(--radius-md); background: var(--surface-recessed); color: var(--tone-strong); font-family: inherit; font-size: 13.5px; outline: 0; }
  input::placeholder { color: var(--tone-tertiary); }
  p { display: flex; gap: 8px; margin: 6px 0; padding: 0 8px; overflow: hidden; color: var(--tone-tertiary); font-size: var(--type-small); line-height: 18px; white-space: nowrap; }
  p.meant { color: var(--tone-strong); }
  small { min-width: 0; overflow: hidden; color: var(--tone-tertiary); font-size: inherit; text-overflow: ellipsis; }
</style>
