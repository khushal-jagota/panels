<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { accountCards } from "../../lib/conversation/accountCards";
  import { resolveModelPicker } from "../../lib/conversation/modelPicker";
  import { queries } from "../../lib/queryCatalogue";
  import UnifiedModelPicker from "../conversation/UnifiedModelPicker.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  let { label, description, rowId, programs, chosen, model, error = null, disabled = false, onchoose }: {
    label: string; description: string; rowId: string; programs: readonly string[];
    chosen: { backend_key: string; account_id: string } | null; model: string | null;
    error?: string | null; disabled?: boolean; onchoose: (value: {backend_key: string; account_id: string; model_id: string}) => void;
  } = $props();
  const backends = createQuery(() => queries.backends());
  const drivers = createQuery(() => queries.drivers());
  const cards = $derived((backends.data ?? []).filter(card => programs.includes(card.backend_key)));
  const rows = $derived(accountCards(cards));
  const savedRow = $derived(chosen?.account_id);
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
  }
  function choose(id: string): void {
    if (!row) return;
    onchoose({backend_key: row.backend_key, account_id: row.account_id, model_id: id});
    browsing = null;
  }
</script>

<SettingsRow {label} {description} {rowId} {error}>
  {#snippet control()}
    <div class="control">
      <UnifiedModelPicker {disabled} view={browsing === null ? savedFace : face(row?.backend_key ?? null, browsing, null)} triggerView={savedFace} snapshots={cards}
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
