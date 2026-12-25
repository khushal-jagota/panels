<script lang="ts">
  import { removeSavedKey, replaceSavedValue, valueLabel, type SavedKey } from "../../lib/connections/savedKeys";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import DangerButton from "./DangerButton.svelte";
  import ExpandingRow from "./ExpandingRow.svelte";
  import KeyIcon from "./KeyIcon.svelte";
  import SecretInput from "./SecretInput.svelte";

  let { saved }: { saved: SavedKey } = $props();
  let editing = $state<string | null>(null);
  let entered = $state("");
  let done = $state<string | null>(null);
  let busy = $state(false);
  let removing = $state(false);
  let error = $state<string | null>(null);
  const lost = $derived(saved.values.some(value => value.needs_value));

  function edit(name: string | null): void { editing = name; entered = ""; error = null; done = null; }
  async function save(name: string): Promise<void> {
    if (!entered.trim() || busy) return;
    busy = true;
    error = null;
    try { await replaceSavedValue(saved, name, entered); edit(null); done = name; }
    catch (problem) { error = errorMessage(problem); }
    finally { busy = false; }
  }
  async function remove(): Promise<void> {
    removing = true;
    error = null;
    try { await removeSavedKey(saved); }
    catch (problem) { error = errorMessage(problem); removing = false; }
  }
</script>

<ExpandingRow rowId={`key:${saved.id}`} name={saved.reference.name} meta={lost ? "Needs its value" : saved.values.map(value => valueLabel(saved, value.name)).join(", ")}>
  {#snippet icon()}<KeyIcon />{/snippet}
  <div class="values">
    {#each saved.values as { name, needs_value } (name)}
      {@const label = valueLabel(saved, name)}
      <div class="value" class:editing={editing === name}>
        <span class="value-name">{label}</span>
        {#if editing === name}
          <SecretInput bind:value={entered} label={`New ${label}`} placeholder="New value" disabled={busy} focus onenter={() => void save(name)} onescape={() => edit(null)} />
          <Button variant="ghost" disabled={busy} onclick={() => edit(null)}>Cancel</Button>
          <Button variant="primary" disabled={busy || !entered.trim()} onclick={() => void save(name)}>{busy ? "Saving…" : "Save"}</Button>
        {:else}
          <span class="state" class:lost={needs_value} role="status">{needs_value ? "Needs its value" : done === name ? "Saved" : "••••••••"}</span>
          <Button variant="ghost" aria-label={`${needs_value ? "Add" : "Replace"} ${label}`} onclick={() => edit(name)}>{needs_value ? "Add" : "Replace"}</Button>
        {/if}
      </div>
    {/each}
  </div>
  {#if error}<p class="key-error" role="alert">{error}</p>{/if}
  <div class="key-foot">
    <span>Agents ask for it by name</span>
    <DangerButton label="Remove" question="Remove for every agent?" busy={removing ? "Removing…" : null} onconfirm={() => void remove()} />
  </div>
</ExpandingRow>

<style>
  .values { border-radius:var(--radius-md); background:var(--surface-recessed); }
  .value { display:flex; align-items:center; gap:var(--space-2); min-height:44px; padding:0 var(--space-1) 0 var(--space-3); font-size:var(--type-row); }
  .value + .value { border-top:1px solid var(--border-raised); }
  .value-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .state { font-size:var(--type-small); color:var(--tone-tertiary); }
  .lost { color:var(--cv-caution); }
  .key-foot { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); margin-top:var(--space-3); font-size:var(--type-small); color:var(--tone-tertiary); }
  .key-error { margin:var(--space-2) 0 0; font-size:var(--type-small); color:var(--accent-error); }
  .value.editing :global(.secret) { flex:2; min-width:0; background:var(--surface-input); }
  @media (max-width:720px) {
    .value.editing { flex-wrap:wrap; justify-content:flex-end; padding-block:var(--space-2); }
    .value.editing .value-name, .value.editing :global(.secret) { flex:1 0 100%; }
  }
</style>
