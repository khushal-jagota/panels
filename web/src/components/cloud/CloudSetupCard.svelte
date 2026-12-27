<script lang="ts">
  import type { RequestDelivery } from "../../../../server/shared/conversationView";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { readSetupFacts } from "../../lib/cloud/setupFacts.svelte";
  import { setupSteps } from "../../lib/cloud/setupSteps";
  import NeedCard from "../connections/NeedCard.svelte";
  import MachineSymbol from "../machines/MachineSymbol.svelte";

  /* The card that asks for the one setup of the cloud, in the chat and in the open step of the task that waits. */
  let { task, agent, settled = null, onanswer, ...answer }: {
    /** The title of the task that waits. */
    task: string;
    agent: string;
    settled?: string | null;
    inChat?: boolean;
    requester?: string | null;
    delivery?: RequestDelivery | null;
    readOnly?: boolean;
    busy?: boolean;
    error?: string | null;
    onDecline?: () => void;
    onanswer?: () => void;
    onRetry?: () => void;
  } = $props();
  const read = readSetupFacts(() => settled === null);
  const steps = $derived(read.facts ? setupSteps(agent, read.facts) : []);
  const done = $derived(steps.filter(step => step.done).length);
</script>

{#snippet icon()}<MachineSymbol icon="cloud" />{/snippet}
<NeedCard {icon} label="Needs a setup" name="Cloud computers" {settled} {...answer}
  reason={done > 0 ? `${done} of ${steps.length} done. “${task}” starts by itself after the last one.` : `“${task}” waits for this. You do it once, for all tasks.`}
  action={{ label: done > 0 ? "Continue" : "Set up", press: () => { onanswer?.(); setUpCloud({ agent, waiting: task }); } }} />
