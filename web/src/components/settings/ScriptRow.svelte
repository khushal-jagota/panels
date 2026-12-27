<script lang="ts">
  import type { WatchSummary } from "../../../../server/watches/contracts";
  import { describe, describe_fault, describe_usage } from "../../../../server/watches/logic/display";
  import { errorMessage } from "../../lib/ui";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import ScheduleRow from "./ScheduleRow.svelte";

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
  <ScheduleRow kind="script" id={script.id} label={script.name} tag="Script" on={script.on}
    done={script.completed_at != null} extra={script.on ? undefined : ask}
    times={script.timing?.times} zone={script.timing?.zone} minutes={script.every_seconds / 60}
    description={[script.ticket && script.ticket.title + ".", describe(script, now, zone), describe_usage(script)].filter(Boolean).join(" ")}
    problem={describe_fault(script, now, zone)} />
{/if}

<style>
  :global(.button.script-delete:not(:disabled)) { color:var(--accent-error) !important; }
  /* On a narrow page this button stands alone below the text, so its word starts where the text starts. */
  @media (max-width: 720px) { :global(.settings-row-actions > .button.script-delete) { margin-left:calc(-1 * var(--button-pad-x)); } }
</style>
