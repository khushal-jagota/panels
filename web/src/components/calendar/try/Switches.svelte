<script lang="ts">
  /** What the sample does now. The key ` opens it. */
  import type { ChangingSample, SampleMood } from "../../../../../server/calendar/testing/changing_sample.ts";
  import { DAY } from "../days";
  import { CLOCK, CLOCKS } from "./start";

  let { sample }: { sample: ChangingSample } = $props();
  let open = $state(false), mood = $state.raw((() => sample.mood)());
  const set = (next: Partial<SampleMood>) => { sample.set_mood(next); mood = sample.mood; };
  function move(by: number): void {
    const calendar = window.calendarTry?.calendar, key = calendar?.openKey(), time = key && calendar!.timeOf(key);
    if (time) calendar!.change(key, { time: { ...time, start: time.start + by, end: time.end + by } });
  }
  function keys(event: KeyboardEvent): void {
    if (event.key === "`" && !(event.target instanceof Element && event.target.closest("input, textarea, [contenteditable=true]"))) { event.preventDefault(); open = !open; }
  }
</script>

<svelte:window onkeydown={keys} />

{#snippet choice(name: string, options: readonly (readonly [string, boolean, () => void])[])}
  <div class="row"><span>{name}</span><span class="segmented">{#each options as [label, on, run] (label)}<button type="button" class="segmented-option" aria-pressed={on} onclick={run}>{label}</button>{/each}</span></div>
{/snippet}

{#if open}<div class="switches" role="group" aria-label="The sample">
  {@render choice("Answers", [["At once", mood.answers_after_ms < 1000, () => set({ answers_after_ms: 80 })], ["After 3 seconds", mood.answers_after_ms >= 1000, () => set({ answers_after_ms: 3000 })]])}
  {@render choice("Changes", [["Taken", !mood.refuses_changes, () => set({ refuses_changes: false })], ["Refused", mood.refuses_changes, () => set({ refuses_changes: true })]])}
  {@render choice("Connection", [["There", mood.has_connection, () => set({ has_connection: true })], ["Lost", !mood.has_connection, () => set({ has_connection: false })]])}
  {@render choice("Events", [["As in the design", !mood.has_many_events, () => set({ has_many_events: false })], ["Many, from February", mood.has_many_events, () => set({ has_many_events: true })]])}
  {@render choice("Weekends", [["Shown", mood.choices.shows_weekends !== false, () => set({ choices: { shows_weekends: true } })], ["Hidden", mood.choices.shows_weekends === false, () => set({ choices: { shows_weekends: false } })]])}
  {@render choice("Trouble", [["None", !mood.is_wrong, () => set({ is_wrong: false })], ["Of each kind", mood.is_wrong, () => set({ is_wrong: true })]])}
  {@render choice("Today", Object.entries(CLOCKS).map(([at, label]) => [label, (localStorage.getItem(CLOCK) ?? Object.keys(CLOCKS)[0]) === at, () => { localStorage.setItem(CLOCK, at); location.reload(); }]))}
  <div class="row"><span>Move the open event</span><span class="moves"><button type="button" class="button button--secondary" onclick={() => move(-60)}>1 hour earlier</button><button type="button" class="button button--secondary" onclick={() => move(60)}>1 hour later</button><button type="button" class="button button--secondary" onclick={() => move(DAY)}>1 day later</button></span></div>
</div>{/if}

<style>
  .switches { position:fixed; z-index:9; left:50%; bottom:16px; translate:-50% 0; display:grid; gap:6px; padding:14px 16px; border-radius:var(--radius-lg); background:var(--surface-raised); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-dialog); font-size:13px; }
  .row { display:flex; align-items:center; justify-content:space-between; gap:24px; } .moves { display:flex; gap:6px; } .moves .button { height:28px; font-size:13px; }
</style>
