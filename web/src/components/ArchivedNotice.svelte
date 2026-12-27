<script lang="ts">
  import { restoreManager } from "../lib/managers/restore";
  import { archivedDay } from "../lib/settings/statusText";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";

  /** Stands where the composer is, on the page of an archived Manager and of each of its Tickets. */
  let { managerId, archivedAt, withManager = false }: { managerId: string; archivedAt: number; withManager?: boolean } = $props();
  let restoring = $state(false);
  let failure = $state<unknown>(null);

  async function restore(): Promise<void> {
    restoring = true;
    failure = null;
    try { await restoreManager(managerId); }
    catch (error) { failure = error; }
    finally { restoring = false; }
  }
</script>

<span class="archived-notice" data-archived-notice>
  {#if withManager}Archived with its Manager {archivedDay(archivedAt)}. Restore the Manager to go on.{:else}Archived {archivedDay(archivedAt)}. Restore it to send a message.{/if}
  <Button disabled={restoring} onclick={() => void restore()}>Restore</Button></span>
{#if failure}<ErrorLine error={failure} />{/if}

<style>
  .archived-notice { display:inline-flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:var(--space-2) var(--space-3); }
</style>
