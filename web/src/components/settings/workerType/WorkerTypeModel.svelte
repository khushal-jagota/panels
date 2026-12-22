<script lang="ts">
  import { useQueryClient } from "@tanstack/svelte-query";
  import { fetchJson, PlannerFetchError } from "../../../lib/api";
  import { createEmployeeConfigurationEditor } from "../../../lib/conversation/employeeConfigurationEditor.svelte";
  import { mutateJson } from "../../../lib/mutate";
  import { queries } from "../../../lib/queryCatalogue";
  import { saveFailureText } from "../../../lib/settings/saveFailure";
  import { same } from "../../../lib/settings/workflowEdits";
  import type { EmployeeConfigurationSnapshot, WorkerManagementDetail, WorkerManagementSettings } from "../../../lib/types";
  import { errorMessage } from "../../../lib/ui";
  import UnifiedModelPicker from "../../conversation/UnifiedModelPicker.svelte";

  /* The model picker beside the title. Only the choice of a model saves. */
  let { workerType, value, error = $bindable(null) }: {
    workerType: string;
    value: EmployeeConfigurationSnapshot;
    error?: string | null;
  } = $props();
  const queryClient = useQueryClient();
  const CHANGED = "Not saved · This changed somewhere else.";

  // Save can finish before the query refreshes. Each open starts from the last saved value.
  let saved = $derived(value);
  let original: EmployeeConfigurationSnapshot;

  async function send(next: EmployeeConfigurationSnapshot, from: EmployeeConfigurationSnapshot): Promise<EmployeeConfigurationSnapshot> {
    const path = `/api/workers/${encodeURIComponent(workerType)}`;
    try {
      return (await mutateJson<WorkerManagementSettings>(`${path}/launch-defaults`, { method: "PUT", body: { ...next, edited_from: from } })).launch_defaults;
    } catch (failure) {
      if (!(failure instanceof PlannerFetchError) || !["revision_conflict", "timeout", "network"].includes(failure.code)) throw failure;
      const stored = (await fetchJson<WorkerManagementDetail>(path).catch(() => { throw failure; })).settings.launch_defaults;
      if (same(stored, next)) return stored;
      if (same(stored, from)) throw failure;
      saved = stored;
      throw new Error(CHANGED);
    }
  }

  const editor = createEmployeeConfigurationEditor(() => saved, async (next) => {
    saved = await send(next, original);
    // An earlier refresh can still carry the previous model after this save.
    await queryClient.cancelQueries({ queryKey: queries.worker(workerType).queryKey, exact: true });
    return saved;
  });
  // With no model saved, the name of the backend stands there, as in the list of Worker types.
  const face = $derived(editor.savedPicker.face ? editor.savedPicker
    : { ...editor.savedPicker, face: editor.savedPicker.backendName, modelFace: editor.savedPicker.backendName });
  $effect(() => {
    if (editor.saveError) error = errorMessage(editor.saveError) === CHANGED ? CHANGED : saveFailureText(editor.saveError, "Could not save. Regular Staff did not change the model.");
    else error = editor.backendsError ? errorMessage(editor.backendsError) : null;
  });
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
    onOpen={() => { original = saved; }}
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
