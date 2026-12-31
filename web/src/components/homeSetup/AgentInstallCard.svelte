<script lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  /** An agent of the setup that did not install shows as a problem in the sidebar. */
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { officeLater } from "../../lib/homeSetup/officeLater.svelte";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { queries } from "../../lib/queryCatalogue";
  import { sidebarRequests } from "../../lib/sidebarCards";
  import AgentDidNotInstall from "./AgentDidNotInstall.svelte";

  const ID = "agent-did-not-install";
  const client = useQueryClient();
  const drivers = createQuery(() => queries.drivers());
  const failed = $derived(onTheirWay(homeAgents.agents(drivers.data?.drivers ?? []), homeAgents.started).find(agent => agent.state === "install_failed"));
  let why: AgentDidNotInstall;
  /** The Boss changes his agent in the office only before his first conversation. */
  async function another(): Promise<void> {
    const { first_task } = await client.fetchQuery(queries.firstTask()).catch(() => ({ first_task: null }));
    if (first_task) officeLater.step = "agent"; else visit("#/settings/backends");
  }
  $effect(() => {
    const agent = failed;
    if (!agent) return;
    sidebarRequests.update(cards => ({ ...cards, [ID]: { id: ID, kind: "problem", size: "slim", title: `${agent.label} did not install`, action: "See why", press: () => why.open(agent) } }));
    return () => sidebarRequests.update(({ [ID]: _, ...others }) => others);
  });
</script>

<AgentDidNotInstall bind:this={why} onother={() => void another()} />
