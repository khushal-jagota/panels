<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { PlannerFetchError } from "../../lib/api";
  import { queries } from "../../lib/queryCatalogue";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ConversationItem from "./items/ConversationItem.svelte";

  import type { ItemIconName } from "./items/ItemIcon.svelte";

  let { ticketId, title, kind, icon = "ticket", label = "Task created" }: {
    ticketId: string;
    title: string;
    kind: "ticket_created" | "proposal_filed" | "proposal_decided";
    icon?: ItemIconName;
    label?: string;
  } = $props();

  const ticket = createQuery(() => ({ ...queries.ticketTitle(ticketId), retry: false }));
  let deleted = $derived(ticket.error instanceof PlannerFetchError && ticket.error.status === 404);
  let name = $derived(deleted || kind !== "ticket_created" ? title : ticket.data?.title ?? title);
</script>

<ConversationItem {icon} label={deleted && kind === "ticket_created" ? "Task deleted" : label} preview={name}
  href={deleted ? null : workspaceAddress({ kind: "ticket", id: ticketId })} data-conversation-row={kind} />
