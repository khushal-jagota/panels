<script lang="ts">
  import type { EmployeeConfigurationSnapshot } from "../../lib/types";
  import { createModelSetting, type ModelDoor } from "../../lib/settings/modelSetting.svelte";
  import UnifiedModelPicker from "../conversation/UnifiedModelPicker.svelte";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  /* The "Model" row of an agent or Worker type: the product's model and effort picker,
     which saves the launch defaults as soon as a model is chosen. A failed save puts the
     picker back and says so under the row. */
  let { description, rowId, value, door }: {
    description?: string;
    rowId: string;
    value: EmployeeConfigurationSnapshot;
    door: ModelDoor;
  } = $props();

  const setting = createModelSetting(() => value, () => door);
  const { editor } = setting;
</script>

<SettingsRow label="Model" {description} {rowId} error={setting.error}>
  {#snippet control()}
    <div class="settings-model-control" data-launch-defaults>
      <SkeletonRegion shape="inline" loading={editor.loading} loadingText="Loading models…" />
      <UnifiedModelPicker
        view={editor.picker}
        triggerView={editor.savedPicker}
        snapshots={editor.backends}
        models={editor.snapshot?.available_models ?? []}
        backendEffortOptions={editor.snapshot?.reasoning_effort_options ?? []}
        chevron="drawn"
        below
        disabled={editor.saving}
        attributes={{ "data-launch-defaults-picker": "" }}
        onOpen={setting.open}
        onRetry={() => editor.loadBackends()}
        onClose={editor.stopBrowsing}
        onChooseBackend={editor.browseBackend}
        onChooseModel={editor.chooseModel}
      />
    </div>
  {/snippet}
</SettingsRow>

<style>
  .settings-model-control { display:flex; align-items:center; gap:var(--space-2); flex:none; min-width:0; margin-right:calc(-1 * var(--button-pad-x)); }
  .settings-model-control :global(.listbox-picker-trigger) { min-height:var(--button-height); padding:0 var(--button-pad-x); gap:var(--button-gap); border:0; border-radius:var(--button-radius); font:var(--weight-button) var(--type-button)/1 var(--font-ui); color:var(--tone-secondary); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .settings-model-control :global(.listbox-picker-trigger:is(:hover, .is-open)) { background:var(--state-step); color:var(--tone-strong); } }
  .settings-model-control :global(.listbox-picker-chevron-drawn) { width:12px; height:12px; margin-right:-2px; color:var(--tone-tertiary); }
</style>
