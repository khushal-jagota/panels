<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import ConnectionCard from "./connections/ConnectionCard.svelte";

  /* The question for a command of this task, in its open step. It is the card of the chat, so an answer here is an answer there. */
  let { ticketId }: { ticketId: string } = $props();
  const asked = createQuery(() => queries.commandApprovalCard(ticketId));
</script>

{#if asked.data?.card}
  <div class="step-card" data-command-approval-step><ConnectionCard onPage card={asked.data.card} /></div>
{/if}

<style>
  .step-card { margin:var(--space-2) var(--space-2) var(--space-3); }
</style>
