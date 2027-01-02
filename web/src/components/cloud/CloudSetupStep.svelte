<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import type { ValidWorkspaceTicket } from "../../lib/ticketWorkspace/contracts";
  import ConnectionCard from "../connections/ConnectionCard.svelte";
  import CloudSetupCard from "./CloudSetupCard.svelte";

  /* The setup card in the open step of a task that waits for the cloud. With a card in the chat it is
     that same card, so an answer here is an answer there. */
  let { ticket }: { ticket: Pick<ValidWorkspaceTicket, "id" | "title" | "employee_account_id" | "cloud"> } = $props();
  const waits = $derived(ticket.cloud?.state === "waits_for_setup");
  const asked = createQuery(() => ({ ...queries.cloudSetupCard(ticket.id), enabled: waits }));
</script>

{#if waits && !asked.isPending}
  <div class="step-card" data-cloud-setup-step>
    {#if asked.data?.card}<ConnectionCard onPage card={asked.data.card} />
    {:else}<CloudSetupCard task={ticket.title} agent={ticket.employee_account_id ?? ""} />{/if}
  </div>
{/if}

<style>
  .step-card { margin:var(--space-2) var(--space-2) var(--space-3); }
</style>
