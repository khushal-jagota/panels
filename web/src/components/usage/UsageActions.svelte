<script lang="ts">
  // Usage's actions in the title row: the provider filter (Tokens and Cost) and the one Refresh.
  import Button from "../Button.svelte";
  import RefreshIcon from "../RefreshIcon.svelte";
  import { floatingPanel } from "../../lib/floatingPanel";
  import { moveMenuFocus } from "../../lib/menuKeys";
  import { popoverIn, popoverOut } from "../../lib/motion/popover";
  import { usageSourceLabel } from "../../lib/usage/usageProviders";
  import type { DriverPresentation } from "../../lib/drivers/contracts";
  import type { UsageTab } from "../../lib/usageAddress";
  let { tab, providerKeys, selectedProviders, busy, drivers, onProviders, onRefresh }: {
    tab: UsageTab; providerKeys: readonly string[];
    selectedProviders: readonly string[]; busy: boolean; drivers: readonly DriverPresentation[] | undefined;
    onProviders: (providers: string[]) => void; onRefresh: () => void;
  } = $props();
  const id = $props.id();
  let open = $state(false);
  let filter = $state<HTMLElement>();
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLElement>();
  /** What Escape gives the focus back to. In a narrow top line the button is folded away, so this is the "•••". */
  let opener: HTMLElement | undefined;
  function toggleOpen(): void {
    open = !open;
    if (!open) return;
    opener = trigger!.getClientRects().length > 0 ? trigger : document.activeElement as HTMLElement;
    // Safari gives a clicked button no focus, and the keys go through it.
    opener!.focus({ preventScroll: true });
  }
  function close(): void { open = false; opener?.focus(); }
  function onkeydown(event: KeyboardEvent): void {
    if (!open) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === "Tab") close();
    else moveMenuFocus(event, [...filter?.querySelectorAll<HTMLElement>("input") ?? []]);
  }
  function toggle(provider: string, checked: boolean): void {
    onProviders(checked ? [...selectedProviders, provider] : selectedProviders.filter(key => key !== provider));
  }
</script>
<svelte:window onpointerdown={event => { if (open && !filter?.contains(event.target as Node)) open = false; }} />
{#if tab !== "limits"}
<span class="provider-filter" bind:this={filter}>
  <button type="button" class="button button--ghost provider-filter-key" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} bind:this={trigger}
    {onkeydown} onclick={toggleOpen}>{selectedProviders.length === providerKeys.length ? "All providers" : `${selectedProviders.length} providers`} <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg></button>
  {#if open}
    <div {id} class="provider-popup popover-panel" role="menu" aria-label="Providers" tabindex="-1" popover="manual" in:popoverIn out:popoverOut bind:this={menu} {@attach floatingPanel(filter, "bottom-end", () => { if (opener !== trigger) menu?.focus({ preventScroll: true }); })} {onkeydown}>
      {#each providerKeys as provider (provider)}
        <label><input type="checkbox" role="menuitemcheckbox" aria-checked={selectedProviders.includes(provider)} checked={selectedProviders.includes(provider)} onchange={event => toggle(provider, event.currentTarget.checked)} />{usageSourceLabel(provider, drivers)}</label>
      {/each}
      {#if !providerKeys.length}<span>No providers reported</span>{/if}
    </div>
  {/if}
</span>
{/if}
<Button class="usage-refresh" aria-busy={busy} disabled={busy} onclick={onRefresh} data-backends-refresh><RefreshIcon spinning={busy} /><span>Refresh</span></Button>
<style>
  :global(.usage-refresh) { gap:var(--space-2); }
  :global(.button.usage-refresh[aria-busy="true"]) { color:var(--tone-strong); }
  .provider-filter { position:relative; display:flex; }
  .provider-filter-key[aria-expanded="true"] { background:var(--button-ghost-fill-hover); color:var(--tone-strong); }
  .provider-filter-key svg { width:12px; height:12px; margin-right:-2px; color:var(--tone-tertiary); }
  .provider-popup { margin:0; min-width:10rem; padding:var(--space-3); border:0; background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); border-radius:var(--radius-lg); }
  .provider-popup label { display:flex; align-items:center; gap:var(--space-2); padding:var(--space-2); color:var(--tone-primary); }
  input { appearance:none; width:var(--space-4); height:var(--space-4); margin:0; border:var(--border-hairline) solid var(--tone-tertiary); border-radius:var(--radius-sm); background:var(--surface-input); }
  input:checked { background:var(--tone-primary); border-color:transparent; }
  input:checked::after { content:""; display:block; width:var(--space-2); height:var(--space-1); margin:var(--space-1) auto; border-left:var(--border-strong) solid var(--surface-ink); border-bottom:var(--border-strong) solid var(--surface-ink); transform:rotate(-45deg); }
  @media (hover:hover) and (pointer:fine) and (min-width:721px) {
    .provider-popup { min-width:176px; }
    .provider-popup label { cursor:pointer; }
    input:checked::after { border-color:var(--popover-fill); }
  }
  input:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--space-1); }
</style>
