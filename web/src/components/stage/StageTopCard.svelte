<script lang="ts">
  import { isDesktopWindow, stageSidebar, stageSidebarPull, toggleStageSidebar } from "../../lib/stage/frame.svelte";
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";
  import RailFocusSwitch from "../RailFocusSwitch.svelte";
  import { sidebarFeel } from "../../lib/stage/sidebarFeel.svelte";
  import SidebarKeys from "../keyboard/SidebarKeys.svelte";

  let { reviewCount, unreachable = false }: { reviewCount: number; unreachable?: boolean } = $props();

  const desktopWindow = isDesktopWindow();
  const sidebarLabel = $derived((stageSidebar.hidden ? "Show sidebar" : "Hide sidebar") + (stageSidebar.hidden && unreachable ? " — cannot reach Regular Staff" : ""));

  const first = (event: PointerEvent): boolean => event.button === 0 && !event.ctrlKey;
  function pressed(event: PointerEvent): void {
    if (!first(event)) return;
    if (sidebarFeel.current === "once") toggleStageSidebar();
    if (sidebarFeel.current === "pull") stageSidebarPull.run?.(true);
  }
  function left(): void {
    if (sidebarFeel.current === "pull") stageSidebarPull.run?.(false);
  }
  function clicked(event: MouseEvent): void {
    // The keyboard's click has no pointer before it, so its detail is 0.
    if (sidebarFeel.current === "once" && event.detail > 0) return;
    toggleStageSidebar();
  }
</script>

{#if desktopWindow}
  <!-- This strip is the workspace window's only drag area. Controls opt out with no-drag. -->
  <div class="window-drag-region" aria-hidden="true"></div>
{/if}
<div class="stage-top-card" class:stage-top-card--away={stageSidebar.hidden} data-stage-top-card data-feel={sidebarFeel.current}>
  <button type="button" class="stage-sidebar-button" aria-label={sidebarLabel} aria-expanded={!stageSidebar.hidden}
    {...shortcutAttributes("sidebar", sidebarLabel)} data-stage-sidebar-button onclick={clicked} onpointerdown={pressed} onpointerleave={left} onpointercancel={left}>
    {#if sidebarFeel.current === "key"}
      <svg viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><defs><clipPath id="sidebar-glyph"><rect x="0.65" y="0.65" width="16.7" height="12.7" rx="3" /></clipPath></defs>
        <g clip-path="url(#sidebar-glyph)"><g class="glyph-pane"><rect x="-6" y="0" width="12.5" height="14" fill="currentColor" stroke="none" opacity="0.32" /><path d="M6.5 0.9v12.2" /></g></g><rect x="0.65" y="0.65" width="16.7" height="12.7" rx="3" /></svg>
    {:else}
    <svg viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><rect x="0.65" y="0.65" width="16.7" height="12.7" rx="3" /><path d="M6.5 0.9v12.2" /><path d="M2.6 3.6h1.9M2.6 5.8h1.9M2.6 8h1.9" /></svg>
    {/if}
    <span class="stage-offline-dot" class:stage-offline-dot--shown={stageSidebar.hidden && unreachable} aria-hidden="true" data-stage-offline-dot></span>
    {#if reviewCount > 0 && !unreachable}<span class="stage-review-pip" class:stage-review-pip--shown={stageSidebar.hidden} aria-hidden={!stageSidebar.hidden} data-stage-review-pip>{reviewCount}</span>{/if}
  </button>
  <SidebarKeys />
  <div class="stage-top-card-focus" aria-hidden={stageSidebar.hidden} inert={stageSidebar.hidden}><RailFocusSwitch /></div>
</div>

<style>
  .window-drag-region { position:absolute; z-index:0; top:0; left:0; right:0; height:var(--window-top-row); -webkit-app-region:drag; }
  .stage-top-card { position:absolute; z-index:30; top:var(--stage-gap); left:var(--stage-gap); width:calc(var(--rail-width) - 2 * var(--stage-gap)); height:var(--stage-card-height); border-radius:var(--stage-radius); background:var(--surface-rail); overflow:clip;
    transition:background-color var(--motion-slow) var(--motion-ease); }
  .stage-top-card--away { width:var(--stage-chip-width); background-color:transparent; }
  .stage-sidebar-button { position:absolute; top:calc((var(--stage-card-height) - var(--window-control-size)) / 2); left:var(--stage-toggle-left); display:grid; place-items:center; width:var(--window-control-size); height:var(--window-control-size); padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; -webkit-app-region:no-drag;
    transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .stage-top-card:not([data-feel="now"]) { min-width:var(--stage-chip-width); transition:none; }
  /* The card stays whole until only the button is left of it. */
  .stage-top-card--away:not([data-feel="now"]) { transition:background-color var(--motion-fast) var(--timing-ease) var(--timing-state-duration); }
  /* The icon's own sidebar goes with the real one, and a press starts it. */
  .glyph-pane { transition:transform var(--timing-move-duration) var(--timing-ease); }
  .stage-top-card--away .glyph-pane { transform:translateX(-4px); }
  .stage-sidebar-button:is(:active, :global([data-key="down"])) .glyph-pane { transform:translateX(-1.2px); }
  .stage-top-card--away .stage-sidebar-button:is(:active, :global([data-key="down"])) .glyph-pane { transform:translateX(-2.6px); }
  [data-feel="key"] .stage-sidebar-button { transition:var(--key-motion), scale var(--timing-state-duration) var(--timing-ease); }
  [data-feel="key"] .stage-sidebar-button:is(:active, :global([data-key="down"])) { scale:0.88; transition-duration:var(--motion-fast); }
  .stage-sidebar-button svg { width:var(--window-control-glyph-width); height:var(--window-control-glyph-height); }
  .stage-sidebar-button:hover, .stage-sidebar-button:active { background:var(--control-sidebar-fill-hover); color:var(--control-lit-ink); }
  .stage-sidebar-button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  :global(:root[data-window-inactive]) .stage-sidebar-button:not(:hover) { color:var(--tone-tertiary); }
  .stage-offline-dot { position:absolute; top:var(--space-1); right:calc(var(--space-1) - var(--border-hairline)); width:var(--desktop-status-dot-size); height:var(--desktop-status-dot-size); border-radius:var(--radius-pill); background:var(--accent-error); box-shadow:0 0 0 var(--desktop-status-dot-ring) var(--stage-ground); pointer-events:none; opacity:0; transform:scale(var(--rail-grip-rest-scale)); transition:opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .stage-offline-dot--shown { opacity:1; transform:none; }
  .stage-review-pip { position:absolute; top:-2px; right:-3px; min-width:15px; height:15px; padding:0 4px; border-radius:var(--radius-pill); background:linear-gradient(var(--accent-badge), var(--accent-badge)), var(--stage-ground); color:var(--accent-bright); font-size:10px; font-weight:var(--weight-title); line-height:15px; text-align:center; font-variant-numeric:tabular-nums; pointer-events:none;
    opacity:0; transform:scale(0.6); transition:opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .stage-review-pip--shown { opacity:1; transform:none; }
  .stage-top-card-focus { position:absolute; top:calc((var(--stage-card-height) - 32px) / 2); left:calc(var(--rail-width) - 2 * var(--stage-gap) - 6px); transform:translateX(-100%); -webkit-app-region:no-drag; transition:opacity var(--motion-base) var(--motion-ease), visibility 0s; }
  .stage-top-card--away .stage-top-card-focus { opacity:0; visibility:hidden; transition:opacity var(--motion-base) var(--motion-ease), visibility 0s linear var(--motion-base); }
  .stage-top-card-focus :global(.focus-switch) { margin:0; }
  @media (prefers-reduced-motion: reduce) { .stage-top-card, .stage-review-pip, .stage-sidebar-button, .stage-offline-dot, .stage-top-card-focus, .glyph-pane { transition:none; } [data-feel="key"] .stage-sidebar-button:is(:active, :global([data-key="down"])) { scale:none; } }
  @media (max-width: 720px) { .stage-top-card { display:none; } }
</style>
