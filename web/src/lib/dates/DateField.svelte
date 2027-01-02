<script lang="ts">
  import { readDate, sayDate, type Day, type Moment } from "../../../../server/shared/dates.ts";
  import { createDateSettings } from "./dateSettings.svelte";
  import SmallMonth from "./SmallMonth.svelte";

  let { value, time = false, marks, onpick }: {
    value: Moment | null;
    /** The place takes a time too. Then a line always says what the field understood. */
    time?: boolean;
    marks?: (first: Day, last: Day) => Iterable<Day>;
    onpick: (moment: Moment) => void;
  } = $props();

  const settings = createDateSettings();
  let words = $state("");
  let month: SmallMonth;
  let input: HTMLInputElement;
  /** The day where the keyboard stands in the month. */
  let standing = $state<Day | null>(null);
  const read = $derived(readDate(words, settings.now, time ? "moment" : "day", settings.chosen.first_day));
  const withTime = (day: Day): Moment => ({ day, time: time ? (read ?? value)?.time ?? null : null });
  const meant = $derived(standing ? withTime(standing) : words.trim() ? read : value);
  const day = $derived((read ?? value)?.day ?? null);
  /** The month shows a day, but not the words that the field left out. */
  const line = $derived(time || !!read?.rest);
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
  /** Escape goes from the month to the field, and from the field to the place around it. */
  function back(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    month.goBack();
    input.focus();
  }
  const focused = (node: HTMLInputElement) => { queueMicrotask(() => node.focus({ preventScroll: true })); };
</script>

<div class={["date-field", { line }]}>
  <input placeholder={time ? "Date, such as 3 March at 1" : "Date, such as 3 March"} aria-label={time ? "Date and time" : "Date"} autocomplete="off" spellcheck="false"
    {@attach focused} bind:this={input} bind:value={words} onkeydown={keys}>
  {#if line}<p class:meant={standing || (words.trim() && read)} role={standing ? undefined : "status"}>{meant ? say(meant) : words.trim() ? "No date yet" : "No date"}{#if !standing && read?.guessed}<small>{read.guessed === "day" ? "the day is a guess" : "the time is a guess"}</small>{:else if !standing && read?.rest},<small>without “{read.rest}”</small>{/if}</p>{/if}
  <div role="presentation" onkeydown={back}><SmallMonth bind:this={month} day={day ?? settings.now.day} chosen={day} {marks} onpick={(one) => pick(withTime(one))} onstand={(one) => (standing = one)} /></div>
</div>

<style>
  .date-field { padding: 10px; }
  input { box-sizing: border-box; width: 100%; height: 32px; margin: 0 0 8px; padding: 0 10px; border: 0; border-radius: var(--radius-md); background: var(--surface-recessed); color: var(--tone-strong); font-family: inherit; font-size: 13.5px; outline: 0; }
  .line input { margin: 0; }
  input::placeholder { color: var(--tone-tertiary); }
  p { display: flex; gap: 8px; margin: 6px 0; padding: 0 8px; overflow: hidden; color: var(--tone-tertiary); font-size: var(--type-small); line-height: 18px; white-space: nowrap; }
  p.meant { color: var(--tone-strong); }
  small { min-width: 0; overflow: hidden; color: var(--tone-tertiary); font-size: inherit; text-overflow: ellipsis; }
</style>
