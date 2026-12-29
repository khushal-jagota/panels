<script lang="ts" generics="Value extends string">
  import type { Snippet } from "svelte";
  import { floatingPanel, type FloatingPanelPlacement } from "../lib/floatingPanel";
  import { popoverIn, popoverOut } from "../lib/motion/popover";

  let { label, options, value, icon, placeholder = "", variant = "secondary", placement, wide = false, caret = true, disabled = false, onchange }: {
    label: string;
    options: readonly { value: Value; label: string; detail?: string; /** A second line, only in the open menu. */ note?: string; disabled?: boolean }[];
    /** What the button says while the value is none of the options. */
    placeholder?: string;
    value: Value;
    icon?: Snippet<[Value]>;
    variant?: "secondary" | "ghost";
    placement?: FloatingPanelPlacement;
    wide?: boolean;
    caret?: boolean;
    disabled?: boolean;
    onchange: (value: Value) => void;
  } = $props();

  const id = $props.id();
  let open = $state(false);
  let trigger = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLElement | null>(null);
  const chosen = $derived(options.find(option => option.value === value));

  function close(): void { open = false; trigger?.focus(); }
  function items(): HTMLElement[] { return [...menu?.querySelectorAll<HTMLElement>("[role='menuitemradio']:not(:disabled)") ?? []]; }
  function key(event: KeyboardEvent): void {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    // Focus is on the button again before the browser moves it on.
    if (event.key === "Tab") { close(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const rows = items();
    const step = event.key === "ArrowDown" ? 1 : rows.length - 1;
    rows[(rows.indexOf(document.activeElement as HTMLElement) + step) % rows.length]?.focus();
  }
  function outside(event: PointerEvent): void {
    const target = event.target as Node;
    if (open && !menu?.contains(target) && !trigger?.contains(target)) open = false;
  }
</script>

<svelte:window onpointerdown={outside} />

<button type="button" class={`button button--${variant} choice`} class:choice--wide={wide} bind:this={trigger} {disabled} aria-haspopup="menu" aria-expanded={open}
  aria-controls={open ? id : undefined} aria-label={`${label}: ${chosen?.label ?? placeholder}`} onclick={() => (open = !open)}>
  {@render icon?.(value)}<span class="choice-name">{chosen?.label ?? placeholder}</span>
  {#if caret}<svg class="choice-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>{/if}
</button>
{#if open}
  <div {id} class="choice-menu popover-panel" role="menu" aria-label={label} tabindex="-1" popover="manual" in:popoverIn out:popoverOut bind:this={menu} onkeydown={key}
    style:min-width={wide && trigger ? `${trigger.offsetWidth}px` : undefined}
    {@attach floatingPanel(trigger, placement ?? (wide ? "bottom-start" : "bottom-end"), () => (items().find(item => item.ariaChecked === "true") ?? items()[0])?.focus({ preventScroll: true }))}>
    {#each options as option (option.value)}
      <button type="button" class="choice-item" role="menuitemradio" disabled={option.disabled} aria-checked={option.value === value} onclick={() => { close(); if (option.value !== value) onchange(option.value); }}>
        {@render icon?.(option.value)}<span>{option.label}{#if option.note}<small class="choice-note">{option.note}</small>{/if}</span>{#if option.detail}<small class="choice-detail">{option.detail}</small>{/if}
        {#if option.value === value}<svg class="choice-tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9" /></svg>{/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .choice-detail { margin-left:auto; padding-left:var(--space-4); color:var(--tone-tertiary); font-size:var(--type-small); }
  .choice-item:disabled { opacity:.5; cursor:default; }
  .choice { max-width:100%; }
  .choice[aria-expanded="true"] { color:var(--tone-strong); }
  .choice.button--secondary[aria-expanded="true"] { background:var(--button-secondary-fill-hover); }
  .choice.button--ghost[aria-expanded="true"] { background:var(--button-ghost-fill-hover); }
  .choice--wide { width:100%; justify-content:flex-start; }
  .choice--wide .choice-caret { margin-left:auto; }
  .choice-name { min-width:0; overflow:hidden; text-overflow:ellipsis; line-height:1.4; }
  .choice .choice-caret { width:12px; height:12px; margin-right:-2px; color:var(--tone-tertiary); }
  .choice :global(svg) { flex:none; }
  .choice-menu { min-width:200px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-1); overflow:auto; border:0; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .choice-item { display:flex; align-items:center; gap:var(--space-2); width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-row); text-align:left; white-space:nowrap; cursor:pointer; }
  .choice-item:focus-visible { background:var(--state-step); color:var(--tone-strong); outline:0; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .choice-item:hover { background:var(--state-step); color:var(--tone-strong); } }
  .choice-note { display:block; max-width:300px; margin-top:2px; color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.4; white-space:normal; }
  .choice-item :global(svg) { flex:none; width:16px; height:16px; }
  .choice-item .choice-tick { width:14px; height:14px; margin-left:auto; color:var(--tone-secondary); }
  @media (pointer: coarse) { .choice-item { min-height:44px; } }
  @media (max-width:319px) { .choice-detail { white-space:normal; } }
</style>
