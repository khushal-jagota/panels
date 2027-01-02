<script lang="ts">
  import HomeModelRow from "../settings/HomeModelRow.svelte";
  import { chosenModel, modelIdOf, pickModel, type ModelChoice, type MemoryView, type ModelUse } from "../../lib/memory/memory";
  let { use, view, error = null, onchoose }: { use: ModelUse; view: MemoryView; error?: string | null; onchoose: (chosen: ModelChoice | null) => void } = $props();
  const label = $derived(({ notes: "Notes", memory: "Memory", deep: "Writing", subagent: "Helpers" })[use]);
  const description = $derived(({
    notes: "Reads finished work and picks out what you said.",
    memory: "Sorts, checks and joins what it learned.",
    deep: "Writes the pages and the guidance for your staff. Answers hard questions.",
    subagent: "Does longer jobs that need tools. On most nights it is not used.",
  })[use]);
  const chosen = $derived(chosenModel(view, use));
  const model = $derived(modelIdOf(view.agents, chosen, use));
</script>

<HomeModelRow {label} {description} rowId={`memory:${use}`} {error} {chosen} {model} programs={view.agents.map(agent => agent.backend_key)}
  onchoose={({backend_key,account_id,model_id}) => onchoose(pickModel(view, use, backend_key, account_id, model_id))} />
