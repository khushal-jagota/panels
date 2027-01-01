<script lang="ts">
  /** One of the models of the memory, with the usual picker. Only an agent of the home machine can answer. */
  import { createQuery } from "../../lib/createQuery";
  import { accountCards, chosenAccountId } from "../../lib/conversation/accountCards";
  import { resolveModelPicker } from "../../lib/conversation/modelPicker";
  import { chosenModel, modelIdOf, pickModel, type ModelChoice, type MemoryView, type ModelUse } from "../../lib/memory/memory";
  import { queries } from "../../lib/queryCatalogue";
  import UnifiedModelPicker from "../conversation/UnifiedModelPicker.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  let { use, view, error = null, onchoose }: { use: ModelUse; view: MemoryView; error?: string | null; onchoose: (chosen: ModelChoice | null) => void } = $props();
  const label = $derived(({ notes: "Notes", memory: "Memory", deep: "Writing", subagent: "Helpers" })[use]);
  const description = $derived(({
    notes: "Reads finished work and picks out what you said.",
    memory: "Sorts, checks and joins what it learned.",
    deep: "Writes the pages and the guidance for your staff. Answers hard questions.",
    subagent: "Does longer jobs that need tools. On most nights it is not used.",
  })[use]);
  const backends = createQuery(() => queries.backends());
  const drivers = createQuery(() => queries.drivers());
  const cards = $derived((backends.data ?? []).filter(card => view.agents.some(agent => agent.backend_key === card.backend_key)));
  const chosen = $derived(chosenModel(view, use));
  const model = $derived(modelIdOf(view.agents, chosen, use));
  const rows = $derived(accountCards(cards));
  const savedRow = $derived(chosen && chosenAccountId(cards, chosen.backend_key, chosen.account_id));
  /** The row of another agent whose models show. */
  let browsing = $state<string | null>(null);
  const row = $derived(rows.find(card => card.account_id === (browsing ?? savedRow)));
  /** A space is no model, so the picker does not fill in the default of the agent. */
  const face = (backendKey: string | null, accountId: string | null, id: string | null) => {
    const picker = resolveModelPicker({ backendKey, accountId, drivers: drivers.data?.drivers, model: id ?? " ", reasoningEffort: null, backends: cards });
    return id === null ? { ...picker, face: "Choose a model", modelFace: "Choose a model" } : picker;
  };
  const savedFace = $derived(face(chosen?.backend_key ?? null, chosen?.account_id ?? null, model));
  function browse(key: string): void {
    browsing = key === savedRow ? null : key;
    // Another account of the same agent keeps the model, so nothing is left to choose.
    if (browsing !== null && chosen && rows.find(card => card.account_id === key)?.backend_key === chosen.backend_key) {
      browsing = null;
      onchoose(use === "deep" && model ? pickModel(view, use, chosen.backend_key, key, model) : { ...chosen, account_id: key });
    }
  }
  function choose(id: string): void {
    const account = browsing === null ? chosen?.account_id ?? null : row?.account_name ? browsing : null;
    onchoose(pickModel(view, use, row?.backend_key ?? chosen!.backend_key, account, id));
    browsing = null;
  }
</script>

<SettingsRow {label} {description} rowId={`memory:${use}`} {error}>
  {#snippet control()}
    <div class="control">
      <UnifiedModelPicker view={browsing === null ? savedFace : face(row?.backend_key ?? null, browsing, null)} triggerView={savedFace} snapshots={cards}
        models={row?.available_models ?? []} backendEffortOptions={[]}
        label={`${label} model`} chevron="drawn" below align="right" onClose={() => { browsing = null; }} onRetry={async () => { await backends.refetch(); }}
        onChooseBackend={browse} onChooseModel={choose} />
    </div>
  {/snippet}
</SettingsRow>

<style>
  .control { display:flex; align-items:center; min-width:0; margin-right:calc(-1 * var(--button-pad-x)); }
  .control :global(.listbox-picker-trigger) { min-height:var(--button-height); padding:0 var(--button-pad-x); gap:var(--button-gap); border:0; border-radius:var(--button-radius); font:var(--weight-button) var(--type-button)/1 var(--font-ui); color:var(--tone-secondary); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .control :global(.listbox-picker-trigger:is(:hover, .is-open)) { background:var(--state-step); color:var(--tone-strong); } }
  .control :global(.listbox-picker-chevron-drawn) { width:12px; height:12px; margin-right:-2px; color:var(--tone-tertiary); }
</style>
