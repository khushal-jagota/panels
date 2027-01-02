<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { adding } from "../../lib/packages/adding.svelte";
  import { packageLook } from "../../lib/packages/look";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { stagePackageColour } from "../../lib/stage/frame.svelte";
  import AddPackage from "../packages/AddPackage.svelte";
  import PackageContent from "../packages/PackageContent.svelte";
  import PackageHead from "../packages/PackageHead.svelte";
  import PackageList from "../packages/PackageList.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";

  /* Packages: the list, and the page of one package. */
  let { detail }: { detail: string | null } = $props();

  let choices = $state<Record<string,Record<string,string>>>({});
  const list = createQuery(() => ({ ...queries.packages(), enabled: detail !== null }));
  const one = createQuery(() => ({ ...queries.package(detail ?? ""), enabled: detail !== null }));
  // The card already has the picture, the name and the line, so the page starts with them.
  const entry = $derived(detail === null ? undefined : one.data ? { ...one.data.package, ...one.data } : list.data?.packages.find(({ id }) => id === detail));
  const colour = $derived(entry ? packageLook(entry).colour : null);
  $effect(() => {
    stagePackageColour.current = colour;
    return () => { stagePackageColour.current = null; };
  });
</script>

{#if detail === null}
  <SettingsPage title="Hire a Manager"><PackageList /></SettingsPage>
{:else}
  {#snippet head()}
    {#if entry}
      <PackageHead id={entry.id} {entry} official={entry.official} added={entry.added_manager_id !== null} error={entry.added_manager_id ? null : adding.get(entry.id)?.error}>
        {#snippet action()}<AddPackage {entry} accounts={choices[entry.id]} onPage />{/snippet}
      </PackageHead>
    {/if}
  {/snippet}
  <div data-package={detail}>
    <SettingsPage title={entry?.title ?? "Ready Manager"} parent={{ label: "Hire a Manager", href: settingsHref("packages") }} {head}>
      <SettingsRead error={one.error} hasData={one.data !== undefined} onRetry={() => one.refetch()} loadingText="Loading this Manager…" failure="Could not load this Manager." first={!entry}>
        {#if one.data}<PackageContent source={one.data.package} managerId={one.data.added_manager_id} accounts={choices[detail] ?? {}} choose={(name,id)=> { if(detail) choices[detail]={...choices[detail],[name]:id}; }} />{/if}
      </SettingsRead>
    </SettingsPage>
  </div>
{/if}
