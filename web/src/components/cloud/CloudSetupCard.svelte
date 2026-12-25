<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { RequestDelivery } from "../../../../server/shared/conversationView";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { setupSteps } from "../../lib/cloud/setupSteps";
  import { queries } from "../../lib/queryCatalogue";
  import NeedCard from "../connections/NeedCard.svelte";
  import MachineSymbol from "../machines/MachineSymbol.svelte";

  /* The card that asks for the one setup of the cloud, in the chat and in the open step of the task that waits. */
  let { task, agent, settled = null, ...answer }: {
    /** The title of the task that waits. */
    task: string;
    agent: string;
    settled?: string | null;
    requester?: string | null;
    delivery?: RequestDelivery | null;
    readOnly?: boolean;
    busy?: boolean;
    error?: string | null;
    onDecline?: () => void;
    onRetry?: () => void;
  } = $props();
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: settled === null }));
  const signIns = createQuery(() => ({ ...queries.agentSignIns(), enabled: settled === null }));
  const steps = $derived(accounts.data && signIns.data ? setupSteps(agent, { accounts: accounts.data.accounts, signIns: signIns.data.sign_ins }) : []);
  const done = $derived(steps.filter(step => step.done).length);
</script>

{#snippet icon()}<MachineSymbol icon="cloud" />{/snippet}
<NeedCard {icon} label="Needs a setup" name="Cloud computers" {settled} {...answer}
  reason={done > 0 ? `${done} of ${steps.length} done. “${task}” starts by itself after the last one.` : `“${task}” waits for this. You do it once, for all tasks.`}
  action={{ label: done > 0 ? "Continue" : "Set up", press: () => setUpCloud({ agent, waiting: task }) }} />
