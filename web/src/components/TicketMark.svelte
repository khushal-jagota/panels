<script lang="ts">
  import MachineActivityMark from "./machines/MachineActivityMark.svelte";
  import RailMark from "./RailMark.svelte";
  import { railMark } from "../lib/railMark";
  import { waitingDecisions } from "../lib/review/decision";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";

  let { ticket }: { ticket: WorkItemTicketFacts } = $props();
  const mark = $derived.by(() => {
    const own = railMark(ticket);
    return own?.kind === "review" && $waitingDecisions.some(decision => decision.ticketId === ticket.id)
      ? { kind: "waiting" as const, name: "Decision waits to be sent" } : own;
  });
</script>

<RailMark kind={mark?.kind} name={mark?.name} conversationId={ticket.conversation_id}>
  {#snippet activity()}
    <MachineActivityMark machineId={ticket.machine_id} locale={ticket.locale} signal={ticket.conversation_signal} conversationId={ticket.conversation_id} completed={ticket.stage === "done"} agentHold={ticket} />
  {/snippet}
</RailMark>
