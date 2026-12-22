<script lang="ts">
  import { fetchJson } from "../../../lib/api";
  import { queries } from "../../../lib/queryCatalogue";
  import { createModelSetting } from "../../../lib/settings/modelSetting.svelte";
  import { saveValue } from "../../../lib/settings/saveEdit";
  import type { EmployeeConfigurationSnapshot, WorkerManagementDetail, WorkerManagementSettings } from "../../../lib/types";
  import UnifiedModelPicker from "../../conversation/UnifiedModelPicker.svelte";

  /* The model picker beside the title. Only the choice of a model saves. */
  let { workerType, value, error = $bindable(null) }: {
    workerType: string;
    value: EmployeeConfigurationSnapshot;
    error?: string | null;
  } = $props();
  const path = $derived(`/api/workers/${encodeURIComponent(workerType)}`);
  const setting = createModelSetting(() => value, () => ({
    save: async (next, from) =>
      (await saveValue<WorkerManagementSettings>(`${path}/launch-defaults`, next, from, queries.worker(workerType).queryKey)).launch_defaults,
    read: async () => (await fetchJson<WorkerManagementDetail>(path)).settings.launch_defaults
  }));
  const { editor } = setting;
  // With no model saved, the name of the backend stands there, as in the list of Worker types.
  const face = $derived(editor.savedPicker.face ? editor.savedPicker
    : { ...editor.savedPicker, face: editor.savedPicker.backendName, modelFace: editor.savedPicker.backendName });
  $effect(() => { error = setting.error; });
</script>

<div class="worker-type-model settings-model-control" title="Model for new Tickets" data-launch-defaults>
  <UnifiedModelPicker
    view={editor.picker}
    triggerView={face}
    snapshots={editor.backends}
    models={editor.snapshot?.available_models ?? []}
    backendEffortOptions={editor.snapshot?.reasoning_effort_options ?? []}
    chevron="none"
    below
    align="right"
    disabled={editor.saving}
    attributes={{ "data-launch-defaults-picker": "" }}
    onOpen={setting.open}
    onRetry={() => editor.loadBackends()}
    onClose={editor.stopBrowsing}
    onChooseBackend={editor.browseBackend}
    onChooseModel={editor.chooseModel}
  />
</div>

<style>
  .worker-type-model { min-width:0; margin-right:calc(-1 * var(--button-pad-x)); }
  .worker-type-model :global(.listbox-picker-trigger) { min-height:var(--button-height); padding:0 var(--button-pad-x); gap:var(--button-gap); border:0; border-radius:var(--button-radius); font:var(--weight-button) var(--type-row)/1 var(--font-ui); color:var(--tone-secondary); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .worker-type-model :global(.listbox-picker-trigger:is(:hover, .is-open)) { background:var(--state-step); color:var(--tone-strong); } }
  @media (max-width: 720px) {
    :global(.settings-page-title-row:has(.worker-type-model)) { row-gap:var(--space-1); }
    :global(.settings-page-actions:has(> .worker-type-model)) { flex-basis:100%; }
    .worker-type-model { margin:0 0 0 calc(-1 * var(--button-pad-x)); }
  }
</style>
