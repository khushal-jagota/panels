<script lang="ts">
  import { fetchJson } from "../../lib/api";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import SettingsSheet from "../settings/SettingsSheet.svelte";

  let { source, name }: { source: string; name: string } = $props();
  let sheet: SettingsSheet;
  let counts = $state<{ archived: number; active: number }>();
  let error = $state("");
  let busy = $state(false);
  async function show(action?: "archive" | "restore") {
    if (busy) return;
    busy = true;
    error = "";
    if (!action) { counts = undefined; sheet.open(); }
    const url = `/api/memory/sources/${encodeURIComponent(source)}/archive`;
    try {
      counts = action ? await mutateJson(url, { method: "POST", body: { action } }) : await fetchJson(url);
    } catch (problem) { error = errorMessage(problem); }
    finally { busy = false; }
  }
</script>

<button class="archive" type="button" aria-label={`Archive or restore ${name}`} onclick={() => void show()}>Archive or restore</button>
<SettingsSheet title={name} bind:this={sheet} scrimCancels onCancel={() => void sheet.close()}>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if counts}
    {#if counts.active}
      <p>Archive stops new reads and hides earlier pages from search. The memory can delete the archived pages permanently after 72 hours.</p>
    {/if}
    {#if counts.archived}
      <p>Restore makes the archived pages searchable again.{source.startsWith("link-") ? " Reading resumes." : " Turn learning on separately to read new items."}</p>
    {/if}
    {#if !counts.active && !counts.archived}<p>There are no saved sources for this account.</p>{/if}
  {:else if busy}<p>Checking saved sources…</p>{/if}
  <div class="settings-actions">
    <Button onclick={() => void sheet.close()}>Close</Button>
    {#if counts?.active}<Button disabled={busy} onclick={() => void show("archive")}>Archive{counts.active > 1 ? ` ${counts.active} sources` : ""}</Button>{/if}
    {#if counts?.archived}<Button variant="primary" disabled={busy} onclick={() => void show("restore")}>Restore{counts.archived > 1 ? ` ${counts.archived} sources` : ""}</Button>{/if}
  </div>
</SettingsSheet>

<style>
  .archive { padding:0; border:0; background:none; color:inherit; font:inherit; text-decoration:underline; text-underline-offset:2px; cursor:pointer; }
  [role="alert"] { color:var(--accent-error); }
</style>
