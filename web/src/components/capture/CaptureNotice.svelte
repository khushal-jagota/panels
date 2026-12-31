<script lang="ts">
  import type { CaptureKeys, CaptureNotice, CapturePanel } from "../../../../desktop/src/bridge";
  import Button from "../Button.svelte";
  import PressKeys from "./PressKeys.svelte";

  let { view, panel }: { view: CaptureNotice; panel: CapturePanel } = $props();
  let root = $state<HTMLElement>()!;
  const ICON = "/static/apple-touch-icon.png";

  // The window of the app takes the size of the words.
  $effect(() => {
    void view;
    const observer = new ResizeObserver(() => { void panel.ready({ width: Math.ceil(root.offsetWidth), height: Math.ceil(root.offsetHeight) }); });
    observer.observe(root);
    return () => observer.disconnect();
  });
  const main = (element: HTMLElement) => { element.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); };
  const use = (keys: CaptureKeys) => { void panel.useKeys(keys); };
</script>

<svelte:window onkeydown={event => { if (event.key === "Escape" && view.kind !== "guide" && view.kind !== "pill") { event.preventDefault(); void panel.answer(false); } }} />

<div class="notice" bind:this={root}>
  {#if view.kind === "sheet"}
    <div class="sheet" role="dialog" aria-labelledby="title" aria-describedby="text">
      <div class="pair" aria-hidden="true">
        {#if view.window}
          <span class="plate"><svg viewBox="0 0 24 24" width="28"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 9h18" /></svg></span>
          <svg class="to" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        {/if}
        <span class="plate"><img src={ICON} alt="" /></span>
      </div>
      <h2 id="title">{view.title}</h2>
      <p id="text">{view.text}</p>
      <div class="answers" {@attach main}>
        <Button variant="primary" class="wide" onclick={() => panel.answer(true)}>{view.yes}</Button>
        {#if view.no}<Button variant="ghost" class="wide" onclick={() => panel.answer(false)}>{view.no}</Button>{/if}
      </div>
    </div>
  {:else if view.kind === "guide"}
    <section class="guide">
      <span class="tile" class:demo={view.demo} aria-hidden="true">
        {#if view.demo === "plus"}<span class="plus">+</span>{/if}
        <img class:comes={view.demo === "plus"} src={ICON} alt="" />
        {#if view.demo === "switch"}<span class="switch"><i></i></span>{/if}
      </span>
      <div class="words" role="status"><b>{view.title}</b><span>{view.text}</span></div>
      {#if view.action}<Button variant="primary" onclick={() => panel.answer(true)}>{view.action}</Button>{/if}
      {#if view.stop}<button class="stop" type="button" aria-label="Stop" title="Stop" onclick={() => panel.answer(false)}>×</button>{/if}
    </section>
  {:else if view.kind === "pill"}
    <div class="pill" role="status">{#if view.busy}<span class="spin" aria-hidden="true"></span>{/if}{view.text}</div>
  {:else}
    <div class="scrim" class:over={view.over}>
      <div class="sheet" role="dialog" aria-labelledby="title">
        <PressKeys free={keys => panel.keysAreFree(keys)} {use} cancel={() => panel.answer(false)} />
      </div>
    </div>
  {/if}
</div>

<style>
  .notice { width:max-content; padding:1px; color:var(--tone-primary); font:var(--type-body)/1.45 var(--font-ui); user-select:none; animation:come var(--timing-state-duration) var(--timing-ease); }
  @keyframes come { from { opacity:0; } }
  .sheet { box-sizing:border-box; width:420px; padding:var(--space-5); border-radius:16px; background:var(--surface-rail); box-shadow:0 0 0 1px var(--border-raised); text-align:center; }
  .pair { display:flex; justify-content:center; align-items:center; gap:var(--space-3); margin-bottom:10px; }
  .plate { display:grid; place-items:center; width:56px; height:56px; border-radius:14px; background:var(--surface-input); color:var(--tone-secondary); }
  .plate img { width:56px; height:56px; border-radius:14px; }
  svg { fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .to { width:18px; height:18px; color:var(--tone-tertiary); }
  h2 { margin:0 0 var(--space-1); font-size:17px; line-height:24px; font-weight:600; color:var(--tone-strong); }
  p { margin:0 0 20px; font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); text-wrap:balance; }
  .answers { display:grid; gap:var(--space-1); }
  .answers :global(.wide) { width:100%; min-height:36px; }
  .guide { box-sizing:border-box; display:flex; align-items:center; gap:var(--space-3); width:430px; padding:var(--space-3); border-radius:16px; background:var(--surface-rail); box-shadow:0 0 0 1px var(--border-raised); }
  .tile { flex:none; display:flex; align-items:center; justify-content:center; gap:10px; min-width:44px; height:44px; border-radius:10px; }
  .tile img { width:44px; height:44px; border-radius:10px; }
  .tile.demo { width:104px; background:var(--surface-recessed); }
  .tile.demo img { width:26px; height:26px; border-radius:6px; }
  .words { flex:1; min-width:0; }
  .words b, .words span { display:block; }
  .words b { font-weight:600; color:var(--tone-strong); }
  .words span { font-size:var(--type-small); color:var(--tone-secondary); }
  .stop { flex:none; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-tertiary); font-size:18px; line-height:1; cursor:pointer; }
  .stop:hover { color:var(--tone-strong); }
  .stop:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--focus-offset); }
  /* The colors of the switch of macOS. */
  .switch { flex:none; box-sizing:border-box; width:38px; height:22px; padding:2px; border-radius:11px; background:#0a72ea; animation:turn-on 2.8s linear infinite; }
  .switch i { display:block; width:18px; height:18px; border-radius:50%; background:#fff; box-shadow:0 1px 2px #0004; transform:translateX(16px); animation:slide 2.8s linear infinite; }
  @keyframes turn-on { 0%, 38% { background:#8c8c8c; } 45%, 92% { background:#0a72ea; } 100% { background:#8c8c8c; } }
  @keyframes slide { 0%, 38% { transform:none; } 45%, 92% { transform:translateX(16px); } 100% { transform:none; } }
  .plus { display:grid; place-items:center; width:26px; height:26px; border-radius:7px; background:var(--surface-selected); color:var(--tone-strong); font-size:18px; }
  .comes { animation:show 2.8s linear infinite; }
  @keyframes show { 0%, 38% { opacity:.15; } 45%, 92% { opacity:1; } 100% { opacity:.15; } }
  .pill { display:flex; align-items:center; gap:10px; padding:10px 18px; border-radius:20px; background:var(--surface-rail); box-shadow:0 0 0 1px var(--border-raised); font-size:var(--type-row); white-space:nowrap; }
  .spin { width:14px; height:14px; box-sizing:border-box; border:2px solid var(--border-raised); border-top-color:currentColor; border-radius:50%; animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  .scrim.over { position:fixed; inset:0; display:grid; place-items:center; border-radius:10px; background:var(--scrim); }
  @media (prefers-reduced-motion:reduce) { .notice, .switch, .switch i, .comes, .spin { animation:none; } }
</style>
