<script lang="ts">
  /** A proposal that this agent filed, or its decision on one. The card holds the filed
   *  proposal, or a link to the Ticket for an old line without its text. */
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import FiledProposal from "./items/FiledProposal.svelte";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { ticketId, ticketTitle, fieldLabel, conversationId, sequence, opens, decision = null }: {
    ticketId: string;
    ticketTitle: string;
    fieldLabel: string;
    conversationId: string;
    sequence: number;
    /** The line has a saved text. */
    opens: boolean;
    decision?: "approve" | "send_back" | null;
  } = $props();
  const action = $derived(decision === null ? "Proposed" : decision === "approve" ? "Approved" : "Sent back");
</script>

{#snippet proposal()}
  {#if opens}<FiledProposal {ticketId} {conversationId} {sequence} />
  {:else}<div class="cv-item-words"><a href={workspaceAddress({ kind: "ticket", id: ticketId })}>{ticketTitle}</a></div>{/if}
{/snippet}

<ConversationItem icon={decision === null ? "ticket" : decision === "approve" ? "check" : "send-back"}
  label={`${action} ${fieldLabel}`} preview={ticketTitle}
  details={proposal}
  data-conversation-row={decision === null ? "proposal_filed" : "proposal_decided"} />
