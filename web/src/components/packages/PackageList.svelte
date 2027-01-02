<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import { adding } from "../../lib/packages/adding.svelte";
  import { packageList } from "../../lib/packages/listPlace.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import PageIcon from "../pageKit/PageIcon.svelte";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsReadFailure from "../settings/SettingsReadFailure.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import AddPackage from "./AddPackage.svelte";
  import MakePackage from "./MakePackage.svelte";
  import PackageCard from "./PackageCard.svelte";

  const read = createQuery(() => queries.packages());
  const official = $derived(read.data?.packages.filter((entry) => entry.official) ?? []);
  const others = $derived(read.data?.packages.filter((entry) => !entry.official) ?? []);
  const words = $derived(packageList.search.trim().toLowerCase());
  const found = $derived(others.filter(({ title, line, ticket_types }) => [title, line, ...ticket_types].join(" ").toLowerCase().includes(words)));

  const navigation = navigationApplication();
  const managers = $derived.by(() => {
    const view = navigation?.selectors.effective;
    return view ? navigation.presentationFor(view).managers.map(({ id, title }) => ({ id, title })) : [];
  });

</script>

{#snippet cards(entries: typeof others)}
  <div class="cards">
    {#each entries as entry (entry.id)}
      <PackageCard id={entry.id} {entry} href={settingsHref("packages", entry.id)} official={entry.official} added={entry.added_manager_id !== null} error={entry.added_manager_id ? null : adding.get(entry.id)?.error}>
        {#snippet action()}<AddPackage {entry} />{/snippet}
      </PackageCard>
    {/each}
  </div>
{/snippet}

<div>
  <SettingsRead error={read.error} hasData={read.data !== undefined} onRetry={() => read.refetch()} loadingText="Loading Managers to hire…">
    {#if official.length}
      <SettingsSection title="By Regular Staff" first rows={false}>{@render cards(official)}</SettingsSection>
    {/if}
    {#if read.data?.list_error && !others.length}
      <SettingsSection title="More Managers"><SettingsReadFailure title="Could not load the list of Managers to hire." error={new Error(read.data.list_error)} disabled={read.isFetching} onRetry={() => void read.refetch()} /></SettingsSection>
    {:else if others.length}
      <SettingsSection title="More Managers" rows={false}>
        <label class="settings-search">
          <PageIcon name="search" />
          <input type="search" aria-label="Find a Manager to hire" placeholder="Find a Manager to hire" autocomplete="off" bind:value={packageList.search} />
        </label>
        {#if found.length}{@render cards(found)}{:else}<p class="none" role="status">Nothing here for “{packageList.search.trim()}”.</p>{/if}
      </SettingsSection>
    {/if}
    {#if read.data?.list_enabled && managers.length}<MakePackage {managers} />{/if}
  </SettingsRead>
</div>

<style>
  .cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(212px, 1fr)); gap:var(--space-3); }
  .none { margin:var(--space-5) 0 0; color:var(--tone-tertiary); font-size:var(--type-body); text-align:center; overflow-wrap:anywhere; }
  @media (max-width: 720px) { .cards { grid-template-columns:1fr; } }
</style>
