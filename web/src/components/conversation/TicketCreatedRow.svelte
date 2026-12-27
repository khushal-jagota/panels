<script lang="ts">
  /** A Ticket the agent created in this chat. The card holds the link to it.
   *
   *  The row records the title the Ticket was created with. Its title is read, so the line
   *  follows a rename. A deleted Ticket keeps the recorded title and has no link. */
  import { createQuery } from "@tanstack/svelte-query";
  import { PlannerFetchError } from "../../lib/api";
  import { queries } from "../../lib/queryCatalogue";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { ticketId, title }: { ticketId: string; title: string } = $props();

  const ticket = createQuery(() => ({ ...queries.ticketTitle(ticketId), retry: false }));
  let deleted = $derived(ticket.error instanceof PlannerFetchError && ticket.error.status === 404);
  let name = $derived(deleted ? title : ticket.data?.title ?? title);
</script>

{#snippet link()}<div class="cv-item-words"><a href={workspaceAddress({ kind: "ticket", id: ticketId })}>{name}</a></div>{/snippet}

<ConversationItem icon="ticket" label={deleted ? "Task deleted" : "Task created"} preview={name}
  details={deleted ? undefined : link} data-conversation-row="ticket_created" />
