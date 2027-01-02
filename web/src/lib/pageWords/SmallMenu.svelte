<script lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import { floatingPanel, type FloatingPanelPlacement } from "../floatingPanel";
  import { moveMenuFocus } from "../menuKeys";
  import { popoverIn, popoverOut } from "../motion/popover";
  import type { MenuRow } from "./contracts";
  import Icon from "./Icon.svelte";

  let { at, rows, label, placement = "bottom-start", width, onclose }: {
    at: Element | VirtualElement;
    rows: readonly MenuRow[];
    label: string;
    placement?: FloatingPanelPlacement;
    width?: number;
    /** `chosen` says that a row was pressed, so the focus is where the row put it. */
    onclose: (chosen: boolean) => void;
  } = $props();

  let menu = $state<HTMLElement>();
  const items = () => [...menu?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []];

  function key(event: KeyboardEvent): void {
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onclose(false); return; }
    moveMenuFocus(event, items());
  }
  function outside({ target }: PointerEvent): void {
    if (!menu?.contains(target as Node) && !(at instanceof Element && at.contains(target as Node))) onclose(false);
  }
</script>

<svelte:window onpointerdown={outside} />

<div class="small-menu popover-panel" role="menu" aria-label={label} tabindex="-1" popover="manual" in:popoverIn out:popoverOut bind:this={menu} onkeydown={key}
  style:width={width ? `${width}px` : null} {@attach floatingPanel(at, placement, () => items()[0]?.focus({ preventScroll: true }))}>
  {#each rows as row (row.id)}
    {#if row.line}<hr />{/if}
    <button type="button" role="menuitem" class:destructive={row.danger} onclick={() => { onclose(true); void row.run(); }}>
      {#if row.icon}<Icon name={row.icon} />{/if}<span>{row.name}</span>
    </button>
  {/each}
</div>

<style>
  .small-menu { min-width:180px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-1); overflow:auto; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  button { display:flex; align-items:center; gap:9px; width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-row); text-align:left; cursor:pointer; }
  button:focus-visible { outline:0; }
  button :global(svg) { color:var(--tone-tertiary); }
  .destructive, .destructive :global(svg) { color:var(--cv-danger); }
  hr { margin:var(--space-1) 10px; border:0; border-top:var(--border-hairline) solid var(--border-color); }
  @media (pointer: coarse) { button { min-height:44px; } }
</style>
