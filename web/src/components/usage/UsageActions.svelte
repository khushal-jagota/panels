<script lang="ts">
  // Usage's actions in the title row: the provider filter (Tokens and Cost) and the one Refresh.
  import Button from "../Button.svelte";
  import RefreshIcon from "../RefreshIcon.svelte";
  import { usageSourceLabel } from "../../lib/usage/usageProviders";
  import type { DriverPresentation } from "../../lib/drivers/contracts";
  import type { UsageTab } from "../../lib/usageAddress";
  let { tab, providerKeys, selectedProviders, busy, drivers, onProviders, onRefresh }: {
    tab: UsageTab; providerKeys: readonly string[];
    selectedProviders: readonly string[]; busy: boolean; drivers: readonly DriverPresentation[] | undefined;
    onProviders: (providers: string[]) => void; onRefresh: () => void;
  } = $props();
  function toggle(provider: string, checked: boolean): void {
    onProviders(checked ? [...selectedProviders, provider] : selectedProviders.filter(key => key !== provider));
  }
</script>
{#if tab !== "limits"}
<details class="provider-filter">
  <summary class="button button--ghost">{selectedProviders.length === providerKeys.length ? "All providers" : `${selectedProviders.length} providers`} <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg></summary>
  <div class="provider-popup">
    {#each providerKeys as provider (provider)}
      <label><input type="checkbox" checked={selectedProviders.includes(provider)} onchange={event => toggle(provider, event.currentTarget.checked)} />{usageSourceLabel(provider, drivers)}</label>
    {/each}
    {#if !providerKeys.length}<span>No providers reported</span>{/if}
  </div>
</details>
{/if}
<Button class="usage-refresh" aria-busy={busy} disabled={busy} onclick={onRefresh} data-backends-refresh><RefreshIcon spinning={busy} /><span>Refresh</span></Button>
<style>
  :global(.usage-refresh) { gap:var(--space-2); }
  :global(.button.usage-refresh[aria-busy="true"]) { color:var(--tone-strong); }
  .provider-filter { position:relative; }
  .provider-filter[open] > summary { background:var(--button-ghost-fill-hover); color:var(--tone-strong); }
  summary { list-style:none; }
  summary svg { width:12px; height:12px; margin-right:-2px; color:var(--tone-tertiary); }
  summary::-webkit-details-marker { display:none; }
  .provider-popup { position:absolute; top:calc(100% + var(--space-2)); right:0; min-width:10rem; padding:var(--space-3); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); border-radius:var(--radius-lg); z-index:5; }
  .provider-popup label { display:flex; align-items:center; gap:var(--space-2); padding:var(--space-2); color:var(--tone-primary); }
  input { appearance:none; width:var(--space-4); height:var(--space-4); margin:0; border:var(--border-hairline) solid var(--tone-tertiary); border-radius:var(--radius-sm); background:var(--surface-input); }
  input:checked { background:var(--tone-primary); border-color:transparent; }
  input:checked::after { content:""; display:block; width:var(--space-2); height:var(--space-1); margin:var(--space-1) auto; border-left:var(--border-strong) solid var(--surface-ink); border-bottom:var(--border-strong) solid var(--surface-ink); transform:rotate(-45deg); }
  :is(summary,input):focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--space-1); }
</style>
