<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount } from "svelte";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import Button from "../Button.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";

  let { hasPackage, onback, ondone }: { hasPackage: boolean; onback: () => void; ondone: (task: string) => Promise<void> } = $props();
  const drivers = createQuery(() => queries.drivers());
  onMount(() => { if (homeAgents.cards === null) void homeAgents.read(false); });
  const agents = $derived(homeAgents.agents(drivers.data?.drivers ?? []));
  const waiting = $derived(agents.some(agent => agent.state === "ready") ? null : onTheirWay(agents, homeAgents.started)[0]);
  const lead = $derived(waiting ? waiting.state === "install_failed" ? "It starts when an agent is ready." : `It starts when ${waiting.label} is ready.`
    : hasPackage ? "The Boss gives it to the right Manager." : "The Boss works on it, and answers you in the app.");
  const example = $derived(hasPackage ? "Customers cannot change their address at checkout" : "Find the best week for our summer fair");

  let text = $state("");
  let continuing = $state(false);
  let problem = $state<string | null>(null);
  async function next(): Promise<void> {
    continuing = true;
    problem = null;
    try { await ondone(text.trim()); } catch (cause) { problem = errorMessage(cause); continuing = false; }
  }
</script>

<OfficeStep name="task" title="Give The Boss a first task." {lead} {onback} wide>
  <div class="task">
    <div class="to" data-avatar-gaze><span>To</span><FeltAvatar owner={{ kind: "chief" }} size={24} role="mini" /><b>The Boss</b></div>
    <textarea bind:value={text} rows="3" placeholder={example} aria-label="First task"
      onkeydown={event => { if (event.key === "Tab" && !event.shiftKey && !text) { event.preventDefault(); text = example; } }}></textarea>
  </div>
  {#snippet buttons()}
    <Button variant={text.trim() ? "primary" : "secondary"} disabled={continuing} onclick={() => void next()}>{text.trim() ? "Continue" : "Skip"}</Button>
    {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
  {/snippet}
</OfficeStep>

<style>
  .task { --tone-secondary: var(--office-card-secondary); --tone-tertiary: var(--office-card-secondary); padding: 10px 16px 12px; border-radius: 12px; background: var(--surface-1); }
  .task:focus-within { box-shadow: 0 0 0 2px var(--focus-ring); }
  .to { display: flex; align-items: center; gap: 8px; height: 32px; color: var(--tone-tertiary); font: 14px/20px var(--font-ui); }
  b { color: var(--tone-strong); font-weight: 500; }
  textarea { display: block; width: 100%; box-sizing: border-box; padding: 4px 0 0; border: 0; outline: 0; resize: none; background: none; box-shadow: none; color: var(--tone-strong); font: 16px/24px var(--font-ui); }
  textarea::placeholder { color: var(--tone-tertiary); }
</style>
