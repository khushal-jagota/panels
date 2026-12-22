<script lang="ts">
  /** An agent of the setup that did not install shows as a problem in the sidebar. */
  import { createQuery } from "@tanstack/svelte-query";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { queries } from "../../lib/queryCatalogue";
  import { sidebarRequests } from "../../lib/sidebarCards";
  import AgentDidNotInstall from "./AgentDidNotInstall.svelte";

  const ID = "agent-did-not-install";
  const drivers = createQuery(() => queries.drivers());
  const failed = $derived(onTheirWay(homeAgents.agents(drivers.data?.drivers ?? []), homeAgents.started).find(agent => agent.state === "install_failed"));
  let why: AgentDidNotInstall;
  $effect(() => {
    const agent = failed;
    if (!agent) return;
    sidebarRequests.update(cards => ({ ...cards, [ID]: { id: ID, kind: "problem", size: "slim", title: `${agent.label} did not install`, action: "See why", press: () => why.open(agent) } }));
    return () => sidebarRequests.update(({ [ID]: _, ...others }) => others);
  });
</script>

<AgentDidNotInstall bind:this={why} onother={() => { window.location.hash = "#/settings/backends"; }} />
