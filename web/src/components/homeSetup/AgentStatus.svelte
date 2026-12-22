<script lang="ts">
  /** An agent that installs behind the steps, in one quiet place. It never opens a window by itself. */
  import { createQuery } from "@tanstack/svelte-query";
  import { fade } from "svelte/transition";
  import { SIGN_IN_REQUEST_EVENT, type SignInRequest } from "../../lib/conversation/signInRequest";
  import { homeAgents, type WatchedAgent } from "../../lib/homeSetup/agentWatch.svelte";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { timingProgress } from "../../lib/motion/timings";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import OfficeLine from "../office/OfficeLine.svelte";

  let { onwhy }: { onwhy: (agent: WatchedAgent) => void } = $props();
  const drivers = createQuery(() => queries.drivers());
  const agents = $derived(homeAgents.agents(drivers.data?.drivers ?? []));
  const agent = $derived(onTheirWay(agents, homeAgents.started)[0] ?? agents.find(item => item.key === homeAgents.news));
  $effect(() => {
    for (const item of agents) if (item.state === "ready" && homeAgents.started.includes(item.key)) homeAgents.arrived(item.key);
  });
  const FADE = matchMedia("(prefers-reduced-motion: reduce)").matches ? { duration: 0 } : timingProgress("state");
  function signIn(backendKey: string): void {
    window.dispatchEvent(new CustomEvent<SignInRequest>(SIGN_IN_REQUEST_EVENT, { detail: { backendKey, machineId: null } }));
  }
</script>

{#if agent}
  <div class="status" role="status" data-agent-status={agent.state} transition:fade={FADE}>
    {#if agent.state === "ready"}<OfficeLine state="done">{agent.label} is ready</OfficeLine>
    {:else if agent.state === "installing"}<OfficeLine state="runs">Installing {agent.label}</OfficeLine>
    {:else if agent.state === "install_failed"}<OfficeLine state="stopped">{agent.label} did not install</OfficeLine><Button onclick={() => onwhy(agent)}>See why</Button>
    {:else}<OfficeLine state="waits">{agent.label} is installed</OfficeLine><Button onclick={() => signIn(agent.key)}>Sign in</Button>{/if}
  </div>
{/if}

<style>
  .status { display: flex; align-items: center; gap: 9px; height: 32px; }
  .status :global(.line) { font-size: 13.5px; }
</style>
