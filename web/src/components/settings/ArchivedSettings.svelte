<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { shownReadError } from "../../lib/connectionSign";
  import { queries } from "../../lib/queryCatalogue";
  import { linkLabels } from "../../lib/markdownLinks";
  import { restoreManager } from "../../lib/managers/restore";
  import { archivedText } from "../../lib/settings/statusText";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import { managerRetirement } from "../ManagerRetirementDialog.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* Archived Managers, the last archived first. The name opens the Manager's page to read. */
  const archived = createQuery(() => queries.archivedManagers());
  const retire = managerRetirement();
  let restoring = $state<string | null>(null);
  let failure = $state<{ id: string; message: string } | null>(null);

  async function restore(id: string): Promise<void> {
    restoring = id;
    failure = null;
    try { await restoreManager(id); }
    catch (error) { failure = { id, message: error instanceof Error ? error.message : "The Manager could not be restored." }; }
    finally { restoring = null; }
  }
</script>

<SettingsPage title="Archived Managers">
  {#if archived.isPending}
    <span class="skeleton-status" role="status">Loading archived Managers…</span>
  {:else if archived.isError && shownReadError(archived.error, archived.data !== undefined)}
    <div class="archived-load-error"><ErrorLine error={archived.error} /><Button onclick={() => archived.refetch()}>Retry</Button></div>
  {:else if archived.data?.managers.length}
    <SettingsSection first>
      {#each archived.data.managers as item (item.id)}
        <SettingsRow label={item.title} rowId={`archived:${item.id}`} error={failure?.id === item.id ? failure.message : null}>
          {#snippet lead()}<a class="archived-open" href={workspaceAddress({ kind: "manager", id: item.id })} aria-label={`Open ${linkLabels(item.title)}`}><FeltAvatar owner={{ kind: "manager", id: item.id }} size={32} role="settled" /></a>{/snippet}
          {#snippet description()}{archivedText(item.archived_at ?? 0, item.ticket_needs?.done ?? 0)}{/snippet}
          {#snippet control()}
            <div class="archived-actions">
              <Button variant="ghost" disabled={restoring === item.id} aria-label={`Delete ${linkLabels(item.title)}`} onclick={() => retire("delete", item.id)}>Delete…</Button>
              <Button disabled={restoring === item.id} aria-label={`Restore ${linkLabels(item.title)}`} onclick={() => void restore(item.id)}>Restore</Button>
            </div>
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  {:else}
    <p class="archived-none">Nothing is archived.</p>
  {/if}
</SettingsPage>

<style>
  .archived-load-error { display:flex; align-items:center; gap:var(--space-3); }
  .archived-none { margin:0; color:var(--tone-tertiary); font-size:var(--type-body); }
  /* The link covers its row, and the buttons stand above it. */
  .archived-open { display:flex; flex:none; }
  .archived-open::after { content:""; position:absolute; inset:2px calc(-1 * var(--page-row-outset)); border-radius:var(--radius-md); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .archived-open:hover::after { background:var(--wash-context); } }
  .archived-open:focus-visible { outline:0; }
  .archived-open:focus-visible::after { outline:var(--focus-width) solid var(--focus-ring); }
  .archived-actions { position:relative; z-index:1; display:flex; gap:var(--space-2); }
</style>
