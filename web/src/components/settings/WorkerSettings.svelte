<script lang="ts">
  import { kept } from "../../lib/keptPage.svelte";
  import LinkedText from "../LinkedText.svelte";
  import { shownReadError } from "../../lib/connectionSign";
  import { createQuery } from "../../lib/createQuery";
  import Button from "../Button.svelte";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import SettingsMarkdownWell from "./SettingsMarkdownWell.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import PageIcon from "../pageKit/PageIcon.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsReadFailure from "./SettingsReadFailure.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsStartingFiles from "./SettingsStartingFiles.svelte";
  import WorkerTypeModel from "./workerType/WorkerTypeModel.svelte";
  import WorkerTypeSkeleton from "./workerType/WorkerTypeSkeleton.svelte";
  import WorkerTypeWorkflow from "./workerType/WorkerTypeWorkflow.svelte";
  import { fold } from "../../lib/motion/fold";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { launchModelParts } from "../../lib/settings/launchModel";
  import { labelize, workerTypeName } from "../../lib/ui";
  import { wideLayout } from "../../lib/stage/frame.svelte";

  /* Workers: one row per Worker type with its stage count and model. A Worker type's page
     holds its model beside the title, the path of its stages with one open stage, and the
     extra starting files of the type, and the specialist skill that Regular Staff generates
     from the stages. */
  let { detail }: { detail: string | null } = $props();

  const workers = createQuery(() => queries.workers());
  const manifests = createQuery(() => ({ ...queries.supportedWorkerTypeManifests(), enabled: detail === null }));
  const backends = createQuery(() => ({ ...queries.backends(), enabled: detail === null }));
  const drivers = createQuery(() => ({ ...queries.drivers(), enabled: detail === null }));
  const worker = createQuery(() => ({ ...queries.worker(detail ?? ""), enabled: detail !== null }));
  const record = createQuery(() => ({ ...queries.workerTypeRecord(detail ?? ""), enabled: detail !== null }));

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
    ...item, label: workerTypeName(item.label), ...launchModelParts(item.launch_defaults, backends.data ?? [], drivers.data?.drivers)
  })));
  const matches = $derived(rows.filter(({label, model, effort}) => {
    const text = [label, model, effort].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }));
  let manifestsByType = $derived(new Map((manifests.data?.worker_types ?? []).map((item) => [item.worker_type, item])));
  let workerDetail = $derived(detail !== null && worker.data?.settings.worker_type === detail ? worker.data : undefined);
  // The page must read this from its first draw. A query tells only of the values that somebody read,
  // so stages that arrive before the settings would stay unseen.
  let workflow = $derived(detail !== null && record.data?.worker_type === detail ? record.data : undefined);
  let name = $derived.by(() => {
    if (detail === null) return "Task types";
    return workerTypeName(workerDetail?.manifest.label
      || workers.data?.workers.find((item) => item.worker_type === detail)?.label
      || labelize(detail));
  });
  const skillOpen = kept("skill-open", false);
  // The text stays while its row closes.
  let skillShown = $state(false);
  $effect.pre(() => { if (skillOpen.value) skillShown = true; });
  let modelError = $state<string | null>(null);
</script>

{#snippet model()}
  {#if workerDetail}
    {#key detail}<WorkerTypeModel workerType={workerDetail.settings.worker_type} value={workerDetail.settings.launch_defaults} bind:error={modelError} />{/key}
  {/if}
{/snippet}
{#snippet modelProblem()}<span class="worker-model-error" role="alert">{modelError}</span>{/snippet}
{#snippet skeleton()}<WorkerTypeSkeleton />{/snippet}

<SettingsPage title={name} parent={detail === null ? undefined : { label: "Task types", href: settingsHref("workers") }}
  actions={detail === null ? undefined : model} meta={detail !== null && modelError ? modelProblem : undefined}>
  {#if detail === null}
    <SettingsRead error={workers.error} hasData={workers.data !== undefined} onRetry={() => workers.refetch()} loadingText="Loading task types…" rows={8}>
      <label class="settings-search">
        <PageIcon name="search" />
        <input type="search" aria-label="Find a task type or model" placeholder={wideLayout.current ? "Find a task type or model" : "Find a type"} autocomplete="off" bind:value={search} />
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
          <p class="settings-none" role="status">{rows.length ? "No matching task types" : "No task types yet."}</p>
        {/each}
      </SettingsSection>
    </SettingsRead>
  {:else}
    {#key detail}
      <SettingsRead error={worker.error ?? record.error} hasData={Boolean(workflow && workerDetail)} onRetry={() => Promise.all([worker.refetch(), record.refetch()])} loadingText="Loading task type…" {skeleton}>
        {#if workflow && workerDetail}
          {@const settings = workerDetail.settings}
          {@const skill = settings.candidate_specialist_skill || settings.specialist_skill}
          <WorkerTypeWorkflow record={workflow} />
          <SettingsStartingFiles fileSet={`worker-type:${settings.worker_type}`} empty="No extra files." />
          <div class="worker-skill">
            <SettingsSection>
              <SettingsRow label="Generated specialist skill">
                {#snippet control()}
                  <Button variant="ghost" aria-expanded={skillOpen.value} aria-controls="worker-settings-skill" onclick={() => (skillOpen.value = !skillOpen.value)}>{skillOpen.value ? "Hide" : "Show"}</Button>
                {/snippet}
              </SettingsRow>
              <div class="worker-skill-fold" id="worker-settings-skill" inert={!skillOpen.value} use:fold={{ open: skillOpen.value, onclosed: () => { skillShown = false; } }}>
                <div>
                  {#if skillShown}
                    <div class="worker-skill-text worker-type-text" data-worker-skill>
                      {#if skill.description}<p class="worker-skill-description"><LinkedText text={skill.description} standalone /></p>{/if}
                      <SettingsMarkdownWell markdown={skill.markdown_body} />
                    </div>
                  {/if}
                </div>
              </div>
            </SettingsSection>
          </div>
        {/if}
      </SettingsRead>
    {/key}
  {/if}
</SettingsPage>

<style>
  .worker-model-error { color:var(--accent-error); }
  .worker-skill { margin-top:var(--space-6); }
  .worker-skill :global(.settings-section) { margin-top:0; }
  .worker-skill :global(.settings-row-title) { color:var(--tone-secondary); }
  .worker-skill-fold { overflow:hidden; }
  .worker-skill-text { display:grid; gap:var(--space-3); padding:0 var(--page-card-pad) var(--space-4); }
  .worker-skill-text :global(.settings-well) { background:var(--stage-ground); box-shadow:none; color:inherit; font-size:inherit; line-height:inherit; }
  .worker-skill-description { margin:0; font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
