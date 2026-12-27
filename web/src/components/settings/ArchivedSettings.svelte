<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { linkLabels } from "../../lib/markdownLinks";
  import { restoreManager } from "../../lib/managers/restore";
  import { archivedText } from "../../lib/settings/statusText";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import { managerDeletion } from "../ManagerRetirementDialog.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import Button from "../Button.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* Archived Managers, the last archived first. The row opens the Manager's page to read,
     and its buttons stand above that link. */
  const archived = createQuery(() => queries.archivedManagers());
  const deleteManager = managerDeletion();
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
  <SettingsRead error={archived.error} hasData={archived.data !== undefined} onRetry={() => archived.refetch()} loadingText="Loading archived Managers…" rows={2}>
    <SettingsSection first>
      {#each archived.data?.managers ?? [] as item (item.id)}
        <SettingsRow label={item.title} rowId={`archived:${item.id}`} openHref={workspaceAddress({ kind: "manager", id: item.id })} leadSize="avatar"
          description={archivedText(item.archived_at ?? 0, Object.values(item.ticket_needs ?? {}).reduce((sum, count) => sum + count, 0))} error={failure?.id === item.id ? failure.message : null}>
          {#snippet lead()}<FeltAvatar owner={{ kind: "manager", id: item.id }} size={32} role="settled" />{/snippet}
          {#snippet actions()}
            <Button variant="ghost" disabled={restoring === item.id} aria-label={`Delete ${linkLabels(item.title)}`} onclick={() => deleteManager(item.id)}>Delete…</Button>
            <Button disabled={restoring === item.id} aria-label={`Restore ${linkLabels(item.title)}`} onclick={() => void restore(item.id)}>Restore</Button>
          {/snippet}
        </SettingsRow>
      {:else}
        <p class="settings-none">Nothing is archived.</p>
      {/each}
    </SettingsSection>
  </SettingsRead>
</SettingsPage>
