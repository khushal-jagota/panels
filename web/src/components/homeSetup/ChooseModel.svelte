<script lang="ts">
  /** The agent and the model of The Boss, from the agents that are ready. */
  import { accountCards } from "../../lib/conversation/accountCards";
  import { agentRow } from "../../lib/homeSetup/agentRow";
  import { createQuery } from "../../lib/createQuery";
  import { onMount } from "svelte";
  import { modelDisplayName } from "../../lib/conversation/composer";
  import { modelIsEnabled } from "../../lib/conversation/modelPicker";
  import type { BackendModel, BackendSnapshot } from "../../lib/conversation/wire";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";
  import AgentMark from "./AgentMark.svelte";

  let { agentPick = $bindable(), modelPick = $bindable(), onback, onchosen }: {
    agentPick: string | null;
    modelPick: string | null;
    onback: () => void;
    onchosen: (backendKey: string, model: string, accountId: string) => Promise<void>;
  } = $props();

  const drivers = createQuery(() => queries.drivers());
  // The page can open again after the choice was saved.
  const boss = createQuery(() => queries.chiefSettings());
  const saved = $derived(boss.data?.launch_defaults);
  let problem = $state<string | null>(null);
  onMount(() => { if (homeAgents.cards === null) void homeAgents.read(false); });

  const loaded = $derived(homeAgents.cards !== null && !!drivers.data && !boss.isPending);
  /** One that installs or waits for its sign-in can be chosen too. It has no list yet. */
  const known = $derived(homeAgents.agents(drivers.data?.drivers ?? []).filter(item => !item.driver.worker_only)
    .flatMap(item => accountCards([item.card]).map(card => ({
      ...item, ...agentRow(card, item.driver), card,
      label: card.account_name ? `${item.label} ${card.account_name}` : item.label,
    }))));
  const agents = $derived([...known.filter(item => item.state === "ready"), ...onTheirWay(known, homeAgents.started)]);
  const agent = $derived(agents.find(item => item.card.account_id === (agentPick ?? saved?.employee_account_id)) ?? agents[0]);

  const isDefault = (card: BackendSnapshot, model: BackendModel) =>
    !!card.default_model_id && [model.model_id, model.resolved_model_id].includes(card.default_model_id);
  /** The agent's own default stands first. */
  const models = $derived(agent ? agent.card.available_models.filter(modelIsEnabled)
    .toSorted((a, b) => Number(isDefault(agent.card, b)) - Number(isDefault(agent.card, a))) : []);
  const wanted = $derived(modelPick ?? (agent?.card.account_id === saved?.employee_account_id ? saved?.employee_launch_model : null));
  const model = $derived(models.find(item => item.model_id === wanted) ?? models[0]);

  let continuing = $state(false);
  async function next(): Promise<void> {
    if (!agent) return;
    continuing = true;
    problem = null;
    // The default stays the agent's own choice, so a newer default needs no change here.
    try { await onchosen(agent.key, !model || isDefault(agent.card, model) ? "" : model.model_id, agent.card.account_id); }
    catch (cause) { problem = errorMessage(cause); continuing = false; }
  }
</script>

<OfficeStep name="model" title="Choose a model for The Boss." lead="You can change it later." {onback} wide>
  {#if loaded && !agent}
    <p class="none" role="status">No agent is ready.</p>
  {:else if loaded && agent}
    <div class="choice">
      <div class="agents" role="group" aria-label="Agent">
        {#each agents as item (item.card.account_id)}
          <button type="button" aria-pressed={item === agent} onclick={() => { agentPick = item.card.account_id; modelPick = null; }}>
            <AgentMark icon={item.driver.icon} /><span>{item.label}</span>
          </button>
        {/each}
      </div>
      <div class="models" role="group" aria-label="Model">
        {#each models as item (item.model_id)}
          <button type="button" aria-pressed={item === model} onclick={() => { agentPick = agent.card.account_id; modelPick = item.model_id; }}>
            <b>{modelDisplayName(agent.card.available_models, item.model_id)}</b>
            {#if isDefault(agent.card, item) && models.length > 1}<small>Default</small>{/if}
            {#if item === model}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.4 3 3 6-6.8" /></svg>{/if}
          </button>
        {:else}
          <button type="button" aria-pressed="true"><b>Default</b><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.4 3 3 6-6.8" /></svg></button>
        {/each}
      </div>
    </div>
  {/if}
  {#snippet buttons()}
    {#if !agent && (loaded || homeAgents.problem)}<Button variant="primary" onclick={() => void homeAgents.read(true)}>Try again</Button>
    {:else}<Button variant="primary" disabled={!loaded || !agent || continuing} onclick={() => void next()}>Continue</Button>{/if}
    {#if problem ?? homeAgents.problem}<p class="office-problem" role="alert">{problem ?? homeAgents.problem}</p>{/if}
  {/snippet}
</OfficeStep>

<style>
  .none { margin: 0; color: var(--tone-strong); font: 15px/22px var(--font-ui); }
  .choice { --tone-secondary: var(--office-card-secondary); --tone-tertiary: var(--office-card-secondary); display: grid; grid-template-columns: minmax(150px, max-content) minmax(0, 1fr); max-width: 460px; min-height: 172px; border-radius: 12px; background: var(--surface-1); overflow: clip; font-family: var(--font-ui); }
  .agents, .models { display: grid; align-content: start; padding: 10px; }
  .agents { gap: 4px; background: var(--page-card-fill); }
  .models { gap: 2px; }
  button { display: flex; align-items: center; min-width: 0; border: 0; border-radius: 9px; background: none; text-align: left; cursor: pointer; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { button:hover { background: var(--wash-hover); } }
  .agents button { gap: 9px; height: 40px; padding: 0 12px 0 7px; color: var(--tone-secondary); font: 500 14px/20px var(--font-ui); white-space: nowrap; }
  .agents button[aria-pressed="true"] { background: var(--surface-selected); color: var(--tone-strong); }
  .models button { gap: 10px; min-height: 48px; padding: 6px 12px; color: var(--tone-strong); font: inherit; }
  b { min-width: 0; overflow-wrap: anywhere; font-size: 15px; font-weight: 500; line-height: 20px; }
  small { margin-left: auto; color: var(--tone-tertiary); font-size: 12.5px; line-height: 17px; }
  svg { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
  b + svg { margin-left: auto; }
</style>
