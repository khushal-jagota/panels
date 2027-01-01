<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { connectionProblem } from "../../lib/connections/problem";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* macOS ties the permission for a folder to the identifier of a program, so the new name of
     Regular Staff lost it. This goes when the Mac allows each folder again. */
  let { machineId, name }: { machineId: string; name: string } = $props();
  const query = createQuery(() => queries.macFolders(machineId));
  const folders = $derived(query.data?.folders ?? []);
  /** The Mac shows its settings for this row now. */
  let opened = $state<string | null>(null);
  let busy = $state(false);
  let error = $state<{ folder: string; text: string } | null>(null);

  async function open(folder: string) {
    busy = true; opened = folder; error = null;
    try { await mutateJson(`/api/connections/mac-folders/${encodeURIComponent(machineId)}`, { method: "POST" }); }
    catch (cause) { opened = null; error = { folder, text: connectionProblem(cause) }; }
    finally { busy = false; }
    await query.refetch();
  }
</script>

{#if folders.some(folder => !folder.allowed)}
  <div class="allow-folders"><SettingsSection first title="Allow again on this Mac" note="Regular Staff has a new name on this Mac. macOS sees it as a new app, so it needs your permission again. Do this on the Mac.">
    {#each folders as folder (folder.name)}
      {#if folder.allowed}
        <SettingsRow label={folder.name} value={{ text: "✓ Allowed" }} rowId={`allow-folder:${folder.name}`} />
      {:else}
        <SettingsRow label={folder.name} rowId={`allow-folder:${folder.name}`} error={error?.folder === folder.name ? error.text : null}
          description={`${opened === folder.name ? `Look at ${name} now. ` : ""}Turn on the folder for Regular Staff Computer under Files and Folders.${opened === folder.name ? "" : " Agents cannot work in it until then."}`}>
          {#snippet control()}<Button disabled={busy} onclick={() => open(folder.name)}>Open settings</Button>{/snippet}
        </SettingsRow>
      {/if}
    {/each}
  </SettingsSection></div>
{/if}

<style>
  .allow-folders { margin-bottom:var(--page-block-gap); }
</style>
