<script lang="ts">
  /** One of the models of the memory, with the usual picker. Only an agent of the home machine can answer. */
  import { createQuery } from "@tanstack/svelte-query";
  import { resolveModelPicker } from "../../lib/conversation/modelPicker";
  import { chosenModel, modelIdOf, pickModel, type ModelChoice, type MemoryView, type ModelUse } from "../../lib/memory/memory";
  import { queries } from "../../lib/queryCatalogue";
  import UnifiedModelPicker from "../conversation/UnifiedModelPicker.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  let { use, view, error = null, onchoose }: { use: ModelUse; view: MemoryView; error?: string | null; onchoose: (chosen: ModelChoice) => void } = $props();
  const label = $derived(({ notes: "Notes", memory: "Memory", deep: "Deep analysis", subagent: "Subagents" })[use]);
  const description = $derived(use === "deep"
    ? "Updates pinned answers. With no updates, it uses 0 tokens a night. Each update takes an estimated 8,000 input tokens and up to 8,192 output tokens."
    : use === "subagent" ? "Handles tasks that do not name a model. A normal night assigns its own models, so this uses 0 tokens." : undefined);
  const backends = createQuery(() => queries.backends());
  const drivers = createQuery(() => queries.drivers());
  const cards = $derived((backends.data ?? []).filter(card => view.agents.some(agent => agent.backend_key === card.backend_key)));
  const chosen = $derived(chosenModel(view, use));
  const model = $derived(modelIdOf(view.agents, chosen, use));
  let browsing = $state<string | null>(null);
  const shown = $derived(browsing ?? chosen?.backend_key ?? null);
  /** A space is no model, so the picker does not fill in the default of the agent. */
  const face = (backendKey: string | null, id: string | null) => {
    const picker = resolveModelPicker({ backendKey, drivers: drivers.data?.drivers, model: id ?? " ", reasoningEffort: null, backends: cards });
    return id === null ? { ...picker, face: "Choose a model", modelFace: "Choose a model" } : picker;
  };
</script>

<SettingsRow {label} {description} rowId={`memory:${use}`} {error}>
  {#snippet control()}
    <div class="control">
      <UnifiedModelPicker view={face(shown, shown === chosen?.backend_key ? model : null)} triggerView={face(chosen?.backend_key ?? null, model)} snapshots={cards}
        models={cards.find(card => card.backend_key === shown)?.available_models ?? []} backendEffortOptions={[]}
        label={`${label} model`} chevron="drawn" below align="right" onClose={() => { browsing = null; }} onRetry={async () => { await backends.refetch(); }}
        onChooseBackend={key => { browsing = key; }} onChooseModel={id => { onchoose(pickModel(view.agents, use, shown!, id)); browsing = null; }} />
    </div>
  {/snippet}
</SettingsRow>

<style>
  .control { display:flex; align-items:center; min-width:0; margin-right:calc(-1 * var(--button-pad-x)); }
  .control :global(.listbox-picker-trigger) { min-height:var(--button-height); padding:0 var(--button-pad-x); gap:var(--button-gap); border:0; border-radius:var(--button-radius); font:var(--weight-button) var(--type-button)/1 var(--font-ui); color:var(--tone-secondary); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .control :global(.listbox-picker-trigger:is(:hover, .is-open)) { background:var(--state-step); color:var(--tone-strong); } }
  .control :global(.listbox-picker-chevron-drawn) { width:12px; height:12px; margin-right:-2px; color:var(--tone-tertiary); }
</style>
