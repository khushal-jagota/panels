<script lang="ts">
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { ticketId, ticketTitle, fieldLabel, decision = null }: {
    ticketId: string;
    ticketTitle: string;
    fieldLabel: string;
    decision?: "approve" | "send_back" | null;
  } = $props();
  const action = $derived(decision === null ? "Proposed" : decision === "approve" ? "Approved" : "Sent back");
</script>

<ConversationItem icon={decision === null ? "ticket" : decision === "approve" ? "check" : "send-back"}
  label={`${action} ${fieldLabel}`} preview={ticketTitle} href={workspaceAddress({ kind: "ticket", id: ticketId })}
  data-conversation-row={decision === null ? "proposal_filed" : "proposal_decided"} />
