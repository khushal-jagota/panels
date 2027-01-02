<script lang="ts">
  import Icon from "../parts/Icon.svelte";
  import { steps } from "../parts/colour";
  import { clock, DAY, span } from "../days";
  import type { GridEvent } from "./events";

  let { event, h24, open = false, height = 24, line = false, join = false, dot = false, time = true, before = false, after = false, place = false, width = 999, onopen }: {
    event: GridEvent; h24: boolean; open?: boolean; height?: number;
    /** One line, for a bar on top and a box of the month. */
    line?: boolean; join?: boolean;
    /** In the month, an event with a time is a dot and words. */
    dot?: boolean; time?: boolean;
    /** It goes on over this edge. */
    before?: boolean; after?: boolean;
    place?: boolean;
    /** Little room shows the start only, and then smaller words. */
    width?: number;
    onopen: () => void;
  } = $props();
  const narrow = $derived(width < 72), dotted = $derived(dot && !event.whole);
  const waiting = $derived(event.look === "waiting" && !event.over);
  /** The name and the time stand below each other only if both fit with the same space at the top and the bottom. */
  const one = $derived(line || height < 40);
  const lines = $derived(Math.max(1, Math.floor((height - 24) / 16)));
  const words = $derived(event.problem ? "Not saved" : event.whole ? "" : event.agent !== null || one || width < (h24 ? 102 : 124) ? clock(event.start, h24) : span(event.start, event.endClock, h24));
  const alone = $derived(event.othersDeclined && !event.over && !event.problem);
  /** On one line the mark stays and the time goes. */
  const marked = $derived(one && Boolean(event.problem || alone || waiting));
  const joins = $derived(join && event.call && !event.over && event.startsIn < DAY && height >= 30);
  const keys = (press: KeyboardEvent) => { if (press.key === "Enter" || press.key === " ") { press.preventDefault(); press.stopPropagation(); onopen(); } };
</script>

<div class={["ev", { open, past: event.over, one, dot: dotted, before, after, narrow, marked, tiny: height < 20 && !line }]} data-look={dotted && event.look !== "no" ? "dot" : event.look} data-event={event.key} role="button" tabindex="0"
  aria-label={`${event.title}, ${words || "all day"}`} style={`${steps(event.colour)};--h:${line ? 22 : Math.min(height, 24)}px`} onclick={(press) => { press.stopPropagation(); onopen(); }} onkeydown={keys}>
  {#if dotted}<i class="spot" data-waiting={event.look === "waiting" || undefined}></i>{/if}
  {#if event.workplace}<span class="sort"><Icon name="place" /></span>{/if}
  {#if one}
    <span class="ev-title">{event.title}</span>{#if words && (time || event.problem) && !(marked && !dot && width < 160)}<span class="ev-time">{words}</span>{/if}
  {:else}
    <span class="ev-title" style:-webkit-line-clamp={lines}>{event.title}</span>
    <span class="ev-time">{words}</span>
    {#if place && event.place && height > 62}<span class="ev-time ev-place">{event.place}</span>{/if}
  {/if}
  {#if event.problem}<b class="lost" title={event.problem}>!</b>{/if}
  {#if alone}<span class="flag" title="Everyone else said no"><Icon name="people" /></span>{/if}
  {#if waiting && !event.problem}<b class="needs" title="Waits for your answer"></b>{/if}
  {#if joins}<a class="join" href={event.call!.link} target="_blank" rel="noreferrer" tabindex="-1" title={`Join ${event.call!.name}`} onclick={(press) => press.stopPropagation()}>Join</a>{/if}
</div>

<style>
  /* The colors of an event. --fill is the same in both themes, and the other steps turn round on paper. */
  .ev { --bg:var(--lit); --ink:#fff; --ink-soft:rgb(255 255 255 / 78%); --edge:transparent; }
  .ev { position:relative; box-sizing:border-box; overflow:hidden; border:0; border-radius:6px; background:var(--bg); color:var(--ink); box-shadow:inset 0 0 0 1px var(--edge); text-align:left; cursor:pointer; outline:0;
    transition:background-color var(--motion-fast) var(--motion-ease), box-shadow var(--timing-state-duration) var(--timing-ease), opacity var(--timing-state-duration) var(--timing-ease); }
  .ev:hover { --bg:var(--fill); }
  .ev.open { --bg:var(--fill); box-shadow:0 0 0 1.5px var(--surface-1), 0 0 0 3px var(--light), 0 6px 16px -4px rgb(0 0 0 / 50%); z-index:6; }
  .ev:active:not(.open) { box-shadow:0 0 0 1.5px var(--surface-1), 0 0 0 3px var(--light); transition-duration:0s; z-index:6; }
  .ev:focus-visible { box-shadow:0 0 0 1.5px var(--surface-1), 0 0 0 3px var(--focus-ring); z-index:6; }
  .ev.past:not(.open) { opacity:.55; }
  .ev[data-look="waiting"] { --bg:var(--deep); --ink:var(--light); --ink-soft:var(--light); --edge:var(--fill); }
  .ev[data-look="maybe"] { --ink:var(--light); --ink-soft:var(--light); background:repeating-linear-gradient(-45deg, var(--deep) 0 7px, var(--rest) 7px 11px); }
  .ev[data-look="no"] { --bg:transparent; --ink:var(--tone-tertiary); --ink-soft:var(--tone-tertiary); --edge:rgb(var(--lift-rgb) / 12%); }
  .ev[data-look="no"] .ev-title { text-decoration:line-through; }
  .ev[data-look="no"]:hover { --bg:rgb(var(--lift-rgb) / 5%); }
  .ev[data-look="quiet"] { --bg:rgb(var(--lift-rgb) / 6%); --ink:var(--tone-secondary); --ink-soft:var(--tone-tertiary); }
  .ev[data-look="quiet"]:hover { --bg:rgb(var(--lift-rgb) / 10%); --ink:var(--tone-strong); }
  .ev[data-look="out"] { --ink:var(--light); --ink-soft:var(--light); background:repeating-linear-gradient(-45deg, var(--deep) 0 4px, transparent 4px 8px); --edge:var(--rest); }
  :global(:root[data-theme="light"]) .ev { --bg:var(--fill); }
  :global(:root[data-theme="light"]) .ev:hover { --bg:color-mix(in oklab, var(--fill) 88%, black); }
  :global(:root[data-theme="light"]) .ev[data-look="waiting"] { --bg:var(--deep); }
  :global(:root[data-theme="light"]) .ev[data-look="no"] { --bg:transparent; }
  :global(:root[data-theme="light"]) .ev[data-look="quiet"] { --bg:rgb(var(--lift-rgb) / 6%); }
  .ev { display:block; width:100%; height:100%; padding:4px 7px; font-size:12.5px; line-height:16px; }
  .ev-title { display:-webkit-box; -webkit-box-orient:vertical; overflow:hidden; font-weight:550; overflow-wrap:anywhere; hyphens:auto; }
  /* Safari ends a cut title with "sea-…". */
  @supports (-webkit-hyphenate-limit-lines:2) { .ev-title { hyphens:manual; -webkit-hyphens:manual; } }
  .ev-time { display:block; overflow:hidden; color:var(--ink-soft); font-size:12px; line-height:16px; white-space:nowrap; font-variant-numeric:tabular-nums; }
  .ev-place { text-overflow:ellipsis; }
  .one { display:flex; flex-wrap:wrap; align-items:center; align-content:flex-start; gap:40px 6px; padding-block:0; line-height:var(--h); } .one > :global(*) { max-width:100%; } .one .ev-title, .one .ev-time { line-height:var(--h); }
  .one .ev-title { display:block; flex:0 1 auto; min-width:0; white-space:nowrap; text-overflow:ellipsis; } .narrow { padding-inline:4px 2px; font-size:11px; line-height:14px; letter-spacing:-.015em; } .narrow .ev-time { font-size:11px; line-height:14px; }
  .one .ev-time { flex:0 0 auto; } .marked { flex-wrap:nowrap; }
  .tiny { font-size:11.5px; } .tiny .ev-time { font-size:11px; }
  .before { border-top-left-radius:0; border-bottom-left-radius:0; } .after { border-top-right-radius:0; border-bottom-right-radius:0; }
  /* The outline of an open event stops where the week stops, so it does not show in the week beside it. */
  .before { clip-path:inset(-6px -6px -6px 0); } .after { clip-path:inset(-6px 0 -6px -6px); } .before.after { clip-path:inset(-6px 0); }
  .one[data-look="quiet"] { flex-wrap:nowrap; } .dot { flex-wrap:nowrap; gap:6px; padding-inline:5px; background:transparent; color:var(--tone-primary); --ink-soft:var(--tone-tertiary); --edge:transparent; }
  .dot .ev-title { order:2; font-weight:450; } .dot .ev-time { order:3; flex:0 0 auto; margin-left:auto; }
  .dot:hover { background:rgb(var(--lift-rgb) / 7%); }
  .dot.open { background:var(--fill); color:#fff; --ink-soft:rgb(255 255 255 / 78%); }
  .spot { order:1; flex:none; width:8px; height:8px; border-radius:50%; background:var(--fill); }
  .spot[data-waiting] { box-sizing:border-box; border:1.5px solid var(--light); background:transparent; }
  .open .spot { background:#fff; }
  .sort { height:var(--h); display:flex; align-items:center; margin-right:-2px; } .sort :global(svg) { width:13px; height:13px; }
  .needs { position:absolute; top:5px; right:5px; width:7px; height:7px; border-radius:50%; background:var(--accent-bright); }
  .lost { position:absolute; top:4px; right:4px; display:grid; place-items:center; width:15px; height:15px; border-radius:50%; background:var(--now); box-shadow:0 0 0 1.5px #fff; color:#fff; font-size:11px; font-weight:700; line-height:1; } .one .lost { position:static; flex:none; order:4; margin:0 2px 0 auto; align-self:center; }
  .one .needs { position:static; flex:none; order:4; margin-left:auto; }
  .flag { position:absolute; top:4px; right:5px; display:flex; } .flag :global(svg) { width:13px; height:13px; stroke:#fff; stroke-width:2; }
  .one .flag { position:static; margin-left:auto; order:4; }
  .join { position:absolute; right:4px; bottom:4px; padding:2px 8px; border-radius:5px; background:rgb(255 255 255 / 92%); color:#121212; font-size:12px; font-weight:550; line-height:16px; text-decoration:none; opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  .ev:hover .join { opacity:1; } .one:hover:has(.join) .ev-time { opacity:0; } .join:hover { background:#fff; }
  .one .join { top:50%; bottom:auto; translate:0 -50%; }
</style>
