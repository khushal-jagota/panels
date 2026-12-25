<script lang="ts">
  import type { WatchSummary } from "../../../../server/watches/contracts";
  import { describe, describe_fault } from "../../../../server/watches/logic/display";
  import { errorMessage } from "../../lib/ui";
  import { mutateJson, mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";

  /* A script that watches a service. The User can delete it while it is off. */
  let { script, zone }: { script: WatchSummary; zone: string } = $props();
  const now = Date.now() / 1000;
  const path = $derived(`/api/watches/${encodeURIComponent(script.id)}`);
  let asking = $state(false);
  let deleting = $state(false);
  let error = $state<unknown>(null);

  async function remove(): Promise<void> {
    deleting = true; error = null;
    try { await mutateJsonAndWaitForScreen(path, { method: "DELETE" }); }
    catch (cause) { error = cause; }
    finally { deleting = false; }
  }
</script>

{#if asking && !script.on}
  <SettingsRow label={script.name} tag="Script" rowId={`script:${script.id}`} stack error={error ? errorMessage(error) : null}
    description="Delete this script? The script and what it remembers will be gone.">
    {#snippet control()}
      <!-- This button comes up near the pointer, so the second click of a double click on "Delete…" does nothing. -->
      <Button variant="ghost" disabled={deleting} onclick={() => { asking = false; error = null; }}>Cancel</Button>
      <Button class="script-delete" disabled={deleting} onclick={event => { if (event.detail <= 1) void remove(); }}>{deleting ? "Deleting…" : "Delete script"}</Button>
    {/snippet}
  </SettingsRow>
{:else}
  {#snippet ask()}<Button variant="ghost" class="script-delete" onclick={() => { asking = true; }}>Delete…</Button>{/snippet}
  <SettingsSwitchRow label={script.name} tag="Script" rowId={`script:${script.id}`} checked={script.on} actions={script.on ? undefined : ask}
    save={on => mutateJson(path + "/switch", { method: "POST", body: { on } })}
    description={(script.ticket ? script.ticket.title + ". " : "") + describe(script, now, zone)}
    problem={describe_fault(script, now, zone)} failureText="Could not save. Regular Staff did not change this script." />
{/if}

<style>
  :global(.button.script-delete:not(:disabled)) { color:var(--accent-error) !important; }
  /* On a narrow page this button stands alone below the text, so its word starts where the text starts. */
  @media (max-width: 720px) { :global(.settings-row-actions > .button.script-delete) { margin-left:calc(-1 * var(--button-pad-x)); } }
</style>
