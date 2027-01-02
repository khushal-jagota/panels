<script lang="ts">
  import { steps } from "../parts/colour";
  import { clock, dateWords, dayOf, span } from "../days";
  import { isLong } from "./layout";
  import type { GridEvent } from "./events";

  let { event, h24, open, ends, onopen }: { event: GridEvent; h24: boolean; open: boolean; /** The line has room for the end too. */ ends: boolean; onopen: () => void } = $props();
  /** What a long event says in place of a time. */
  const whole = $derived.by(() => { const last = dayOf(event.end - 1); return last > dayOf(event.start) ? `To ${dateWords(last)}` : "All day"; });
  const place = $derived(/^(?:[+\d]|https?:)/.test(event.place) ? "" : event.place);
</script>

<div class={["line", { gone: event.over, no: event.look === "no", open }]} data-event={event.key} style={steps(event.colour)}>
  <button type="button" onclick={onopen}>
    <span class={["time", { ends, h12: !h24 }]}>{isLong(event) ? whole : ends && event.agent === null && event.end > event.start ? span(event.start, event.endClock, h24) : clock(event.start, h24)}</span>
    <i data-waiting={event.look === "waiting" || event.look === "maybe" || undefined}></i>
    <span class="title">{event.title}</span>
    <span class="place">{place}</span>
    {#if event.problem}<span class="lost">Not saved</span>{/if}
    {#if event.look === "waiting"}<b class="needs" title="Waits for your answer"></b>{/if}
  </button>
  {#if event.call && !event.over && event.startsIn < 30}<a class="button button--secondary" href={event.call.link} target="_blank" rel="noreferrer" title={`Join ${event.call.name}`}>Join</a>{/if}
</div>

<style>
  .line { position:relative; display:flex; align-items:center; height:36px; border-radius:var(--radius-md); color:var(--tone-primary); transition:var(--key-motion); }
  button { flex:1; min-width:0; display:flex; align-items:center; gap:12px; height:100%; padding:0 10px; border:0; border-radius:inherit; background:none; color:inherit; font:inherit; text-align:left; cursor:pointer; }
  .line:hover { box-shadow:inset 0 0 0 99px var(--key-step), var(--key-shadow); translate:0 var(--key-lift); } .line:is(.open, :has(button:active)) { background:var(--key-held); box-shadow:var(--key-held-shadow); translate:none; }
  button:focus-visible { outline:1.5px solid var(--focus-ring); }
  .time { flex:none; min-width:50px; color:var(--tone-tertiary); font-size:13px; font-variant-numeric:tabular-nums; white-space:nowrap; } .ends { min-width:88px; } .h12 { min-width:64px; } .ends.h12 { min-width:128px; }
  i { flex:none; width:4px; height:18px; border-radius:2px; background:var(--fill); } /* Safari fills a shadow inside such a thin bar. */ i[data-waiting] { box-sizing:border-box; border:1.5px solid var(--light); background:transparent; }
  .title { flex:0 1 auto; min-width:0; overflow:hidden; font-size:14px; font-weight:500; text-overflow:ellipsis; white-space:nowrap; }
  .place { flex:1 1 0; min-width:0; overflow:hidden; color:var(--tone-tertiary); font-size:13px; text-overflow:ellipsis; white-space:nowrap; }
  .gone { opacity:.5; } .no .title { text-decoration:line-through; color:var(--tone-tertiary); } .needs { flex:none; width:7px; height:7px; border-radius:50%; background:var(--accent-bright); }
  .lost { flex:none; color:var(--accent-error); font-size:13px; }
  a { flex:none; height:26px; margin-right:10px; text-decoration:none; }
</style>
