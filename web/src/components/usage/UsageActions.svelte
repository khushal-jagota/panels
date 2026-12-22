<script lang="ts">
  // Usage's actions on the top line: the provider filter (Tokens and Cost) and the one Refresh.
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
  <button type="button" class="provider-filter-key" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} bind:this={trigger}
    {onkeydown} onclick={toggleOpen}>{selectedProviders.length === providerKeys.length ? "All providers" : `${selectedProviders.length} providers`} <span aria-hidden="true">⌄</span></button>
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
<Button variant="ghost" class="usage-refresh" aria-busy={busy} disabled={busy} onclick={onRefresh} data-backends-refresh><RefreshIcon spinning={busy} /><span>Refresh</span></Button>
<style>
  :global(.usage-refresh) { gap:var(--space-2); }
  :global(.button.usage-refresh[aria-busy="true"]) { color:var(--tone-strong); }
  .provider-filter { position:relative; display:flex; align-items:center; height:var(--page-control-height); padding:0 var(--space-2); font-size:var(--type-small); color:var(--tone-secondary); }
  .provider-filter-key { padding:0; border:0; background:none; color:inherit; font:inherit; letter-spacing:inherit; cursor:pointer; white-space:nowrap; }
  .provider-popup { margin:var(--space-1) 0 0; min-width:10rem; padding:var(--space-3); background:var(--surface-2); box-shadow:var(--shadow-float); border-radius:var(--page-card-radius); }
  .provider-popup label { display:flex; align-items:center; gap:var(--space-2); padding:var(--space-2); color:var(--tone-primary); }
  input { appearance:none; width:var(--space-4); height:var(--space-4); margin:0; border:var(--border-hairline) solid var(--tone-tertiary); border-radius:var(--radius-sm); background:var(--surface-input); }
  input:checked { background:var(--tone-primary); border-color:transparent; }
  input:checked::after { content:""; display:block; width:var(--space-2); height:var(--space-1); margin:var(--space-1) auto; border-left:var(--border-strong) solid var(--surface-ink); border-bottom:var(--border-strong) solid var(--surface-ink); transform:rotate(-45deg); }
  @media (hover:hover) and (pointer:fine) and (min-width:721px) {
    .provider-filter { padding:0; }
    .provider-filter-key { display:flex; align-items:center; gap:var(--space-1); height:28px; padding-inline:var(--space-2); border-radius:var(--radius-md); }
    .provider-popup { min-width:176px; margin:0; }
    .provider-popup label { cursor:pointer; }
    input:checked::after { border-color:var(--popover-fill); }
  }
  :is(.provider-filter-key,input):focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--space-1); }
</style>
