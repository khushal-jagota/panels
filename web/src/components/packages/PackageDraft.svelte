<script lang="ts">
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import type { ManagerPackageResponse } from "../../../../server/packages/contracts";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import type { ResourceQueryData } from "../../lib/resourceVersions/query";
  import { errorMessage } from "../../lib/ui";
  import PageLine from "../pageHeader/PageLine.svelte";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import PackageContent from "./PackageContent.svelte";
  import PackageHead from "./PackageHead.svelte";
  import PackageState from "./PackageState.svelte";
  import WaitingButton from "./WaitingButton.svelte";

  /* The page where an author sees their package as other people see it, and publishes it. */
  let { managerId, place }: { managerId: string; place: readonly (string | { label: string; href: string })[] } = $props();
  const queryClient = useQueryClient();
  const read = createQuery(() => queries.managerPackage(managerId));
  const published = $derived(read.data?.published?.revision === read.data?.draft_revision);
  let publishing = $state(false);
  let error = $state<string | null>(null);

  async function publish(): Promise<void> {
    const draft_revision = read.data?.draft_revision;
    publishing = true;
    error = null;
    try {
      const answer = await mutateJson<ManagerPackageResponse>(`/api/managers/${encodeURIComponent(managerId)}/package/publish`, { method: "POST", body: { draft_revision } });
      queryClient.setQueryData<ResourceQueryData<ManagerPackageResponse>>(queries.managerPackage(managerId).queryKey, { body: answer, epoch: null, revision: null, decodedBytes: 0 });
    } catch (failure) {
      error = errorMessage(failure);
    } finally {
      publishing = false;
    }
  }
</script>

<PageLine facts={[...place, "Copy for others"]} />
<div class="package-draft" data-package={`draft-${managerId}`}>
  <SettingsRead error={read.error} hasData={read.data !== undefined} onRetry={() => read.refetch()} loadingText="Loading the draft…">
    {#if read.data?.draft}
      {@const draft = read.data.draft}
      <PackageHead id={`draft-${managerId}`} entry={draft} {error}>
        {#snippet action()}{#if published}<PackageState word="Published" />{:else if read.data?.list_enabled}<WaitingButton word="Publish" variant="primary" waiting={publishing} onclick={() => void publish()} />{/if}{/snippet}
      </PackageHead>
      <PackageContent source={draft} />
    {:else}
      <p class="none">This Manager has no draft yet.</p>
    {/if}
  </SettingsRead>
</div>

<style>
  .package-draft { line-height:normal; }
  .none { margin:0; color:var(--tone-tertiary); font-size:var(--type-body); }
</style>
