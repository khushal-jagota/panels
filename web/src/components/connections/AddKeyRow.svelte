<script lang="ts">
  import { addSavedKey, valueName } from "../../lib/connections/savedKeys";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import Fold from "./Fold.svelte";
  import SecretInput from "./SecretInput.svelte";

  const MOST_VALUES = 20;
  const id = $props.id();
  let open = $state(false);
  let name = $state("");
  let values = $state([{ name: "", value: "" }]);
  let busy = $state(false);
  let error = $state<string | null>(null);
  const many = $derived(values.length > 1);
  const ready = $derived(name.trim() !== "" && values.every(value => value.value.trim() && (!many || value.name)));

  function clear(): void { name = ""; values = [{ name: "", value: "" }]; error = null; }
  async function save(): Promise<void> {
    if (!ready || busy) return;
    if (many && new Set(values.map(value => value.name)).size !== values.length) { error = "Two values have the same name."; return; }
    busy = true;
    error = null;
    try { await addSavedKey(name.trim(), values); open = false; clear(); }
    catch (problem) { error = connectionProblem(problem); }
    finally { busy = false; }
  }
</script>

<div class="add-key" class:open data-connection-row="add-key">
  <button type="button" class="disclosure-row" aria-expanded={open} aria-controls={id} onclick={() => { open = !open; if (!open) clear(); }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" /></svg><span>Add a key</span>
  </button>
  <Fold {open} {id}>
    <form autocomplete="off" onsubmit={event => { event.preventDefault(); void save(); }}>
      <input class="settings-input" aria-label="Key name" placeholder="Name" maxlength="200" autocomplete="off" spellcheck="false" disabled={busy} bind:value={name} />
      {#each values as value, index (value)}
        <div class="value">
          {#if many}<input class="settings-input" aria-label={`Name of value ${index + 1}`} placeholder="client_id" autocomplete="off" autocapitalize="off" spellcheck="false" disabled={busy}
            bind:value={() => value.name, text => { value.name = valueName(text); }} />{/if}
          <SecretInput bind:value={value.value} label={many ? `Value ${index + 1}` : "Value"} placeholder="Value" disabled={busy} onenter={() => void save()} />
          {#if many}<button type="button" class="drop disclosure-row" aria-label={`Remove value ${index + 1}`} disabled={busy} onclick={() => { values.splice(index, 1); }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg></button>{/if}
        </div>
      {/each}
      {#if error}<p role="alert">{error}</p>{/if}
      <div class="acts">
        <button type="submit" class="button button--primary" disabled={busy || !ready}>{busy ? "Saving…" : "Save key"}</button>
        {#if values.length < MOST_VALUES}<Button variant="ghost" disabled={busy} onclick={() => { values.push({ name: "", value: "" }); }}>Add a value</Button>{/if}
      </div>
    </form>
  </Fold>
</div>

<style>
  .add-key { border-radius:var(--radius-lg); transition:background-color var(--motion-slow) var(--motion-ease), box-shadow var(--motion-slow) var(--motion-ease); }
  .add-key.open { background:var(--page-card-fill); box-shadow:var(--page-card-lift); }
  .add-key > button { position:relative; display:flex; align-items:center; gap:9px; width:100%; min-height:42px; padding:0 var(--space-4); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-body); text-align:start; cursor:pointer; }
  svg { flex:none; width:16px; height:16px; color:var(--tone-tertiary); }
  form { display:grid; gap:var(--space-2); padding:var(--space-1) var(--space-4) var(--space-4); }
  .value { display:flex; align-items:center; gap:var(--space-2); }
  .value > :global(.settings-input) { flex:1; min-width:0; }
  .value > :global(.secret) { flex:2; }
  form :global(.settings-input) { min-height:36px; background:var(--surface-recessed); }
  .drop { position:relative; display:grid; place-items:center; flex:none; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; cursor:pointer; }
  .acts { display:flex; gap:var(--space-2); margin-top:var(--space-1); }
  p { margin:0; font-size:var(--type-small); color:var(--accent-error); }
  @media (prefers-reduced-motion:reduce) { .add-key { transition:none; } }
</style>
