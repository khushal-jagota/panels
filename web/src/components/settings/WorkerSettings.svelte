<script lang="ts">
  import LinkedText from "../LinkedText.svelte";
  import { shownReadError } from "../../lib/connectionSign";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import Button from "../Button.svelte";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import SettingsMarkdownWell from "./SettingsMarkdownWell.svelte";
  import SettingsModelRow from "./SettingsModelRow.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import PageIcon from "../pageKit/PageIcon.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsReadFailure from "./SettingsReadFailure.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsWorkflowSection from "./SettingsWorkflowSection.svelte";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { launchModelParts } from "../../lib/settings/launchModel";
  import { labelize } from "../../lib/ui";
  import type { EmployeeConfigurationSnapshot, WorkerManagementSettings } from "../../lib/types";

  /* Workers: one row per Worker type with its stage count and model. A Worker type's page
     holds its model picker, its workflow preset and the specialist skill Panels generates
     from that workflow. */
  let { detail }: { detail: string | null } = $props();

  const queryClient = useQueryClient();
  const workers = createQuery(() => queries.workers());
  const manifests = createQuery(() => ({ ...queries.supportedWorkerTypeManifests(), enabled: detail === null }));
  const backends = createQuery(() => ({ ...queries.backends(), enabled: detail === null }));
  const drivers = createQuery(() => ({ ...queries.drivers(), enabled: detail === null }));
  const worker = createQuery(() => ({ ...queries.worker(detail ?? ""), enabled: detail !== null }));

  let sortedWorkers = $derived(
    [...(workers.data?.workers ?? [])].sort(
      (left, right) =>
        left.label.localeCompare(right.label, undefined, { sensitivity: "base" }) ||
        left.worker_type.localeCompare(right.worker_type)
    )
  );
  let search = $state("");
  const terms = $derived(search.trim().toLowerCase().split(/\s+/));
  const rows = $derived(sortedWorkers.map(item => ({
    ...item, ...launchModelParts(item.launch_defaults, backends.data ?? [], drivers.data?.drivers)
  })));
  const matches = $derived(rows.filter(({label, model, effort}) => {
    const text = [label, model, effort].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }));
  let manifestsByType = $derived(new Map((manifests.data?.worker_types ?? []).map((item) => [item.worker_type, item])));
  let workerDetail = $derived(detail !== null && worker.data?.settings.worker_type === detail ? worker.data : undefined);
  let name = $derived.by(() => {
    if (detail === null) return "Worker types";
    return workerDetail?.manifest.label
      || workers.data?.workers.find((item) => item.worker_type === detail)?.label
      || labelize(detail);
  });
  let skillOpen = $state(false);
  // Each Worker type's page opens with its generated skill hidden.
  $effect.pre(() => { void detail; skillOpen = false; });

  async function saveLaunchDefaults(
    workerType: string,
    next: EmployeeConfigurationSnapshot,
    original: EmployeeConfigurationSnapshot
  ): Promise<EmployeeConfigurationSnapshot> {
    const saved = await mutateJson<WorkerManagementSettings>(
      `/api/workers/${encodeURIComponent(workerType)}/launch-defaults`,
      { method: "PUT", body: { ...next, edited_from: original } }
    );
    // An earlier refresh can still carry the previous model after this save.
    await queryClient.cancelQueries({ queryKey: queries.worker(workerType).queryKey, exact: true });
    return saved.launch_defaults;
  }
</script>

<SettingsPage title={name} parent={detail === null ? undefined : { label: "Worker types", href: settingsHref("workers") }}>
  {#if detail === null}
    <SettingsRead error={workers.error} hasData={workers.data !== undefined} onRetry={() => workers.refetch()} loadingText="Loading Worker types…" rows={8}>
      <label class="settings-search">
        <PageIcon name="search" />
        <input type="search" aria-label="Find a Worker type or model" placeholder="Find a Worker type or model" autocomplete="off" bind:value={search} />
      </label>
      <SettingsSection first>
        {#if shownReadError(manifests.error, manifests.data !== undefined)}
          <SettingsReadFailure title="Could not read the stages." error={manifests.error} disabled={manifests.isFetching} onRetry={() => void manifests.refetch()} />
        {/if}
        {#each matches as item (item.worker_type)}
          {@const manifest = manifestsByType.get(item.worker_type)}
          <SettingsRow label={item.label} href={settingsHref("workers", item.worker_type)} rowId={`workers:${item.worker_type}`} value={{ text: item.model, quiet: item.effort }}>
            {#snippet description()}
              <SkeletonRegion shape="inline" loading={!manifest && manifests.isFetching} loadingText="Loading stages…">
                {#if manifest}{manifest.stages.length} {manifest.stages.length === 1 ? "stage" : "stages"}
                {:else if !manifests.isFetching}Stages unavailable{/if}
              </SkeletonRegion>
            {/snippet}
          </SettingsRow>
        {:else}
          <p class="settings-none" role="status">{rows.length ? "No matching Worker types" : "No Worker types yet."}</p>
        {/each}
      </SettingsSection>
    </SettingsRead>
  {:else}
    {#key detail}
      <SettingsRead error={worker.error} hasData={Boolean(workerDetail)} onRetry={() => worker.refetch()} loadingText="Loading Worker type…" rows={1}>
        {#if workerDetail}
          {@const settings = workerDetail.settings}
          {@const skill = settings.candidate_specialist_skill || settings.specialist_skill}
          <SettingsSection first>
            <SettingsModelRow description="New Tickets of this type start with it." rowId={`workers:${settings.worker_type}:model`}
              value={settings.launch_defaults} onSave={(next, original) => saveLaunchDefaults(settings.worker_type, next, original)} />
          </SettingsSection>
          <SettingsWorkflowSection workerType={settings.worker_type} {name} />
          <SettingsSection>
            <SettingsRow label="Generated specialist skill" description="Read-only. Regular Staff builds it from the workflow.">
              {#snippet control()}
                <Button variant="ghost" aria-expanded={skillOpen} aria-controls="worker-settings-skill" onclick={() => (skillOpen = !skillOpen)}>{skillOpen ? "Hide" : "Show"}</Button>
              {/snippet}
              {#snippet after()}
                {#if skillOpen}
                  <div class="worker-settings-skill" id="worker-settings-skill" data-worker-skill>
                    {#if skill.description}<p class="worker-settings-skill-description"><LinkedText text={skill.description} standalone /></p>{/if}
                    <SettingsMarkdownWell markdown={skill.markdown_body} />
                  </div>
                {/if}
              {/snippet}
            </SettingsRow>
          </SettingsSection>
        {/if}
      </SettingsRead>
    {/key}
  {/if}
</SettingsPage>

<style>
  .worker-settings-skill { display:grid; gap:var(--space-3); }
  .worker-settings-skill-description { margin:0; font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
