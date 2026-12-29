<script lang="ts">
  import TicketLinkRow from "./TicketLinkRow.svelte";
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

{#if opens}
  <ConversationItem icon="ticket" label={`Proposed ${fieldLabel}`} preview={ticketTitle} data-conversation-row="proposal_filed">
    {#snippet details()}<FiledProposal {ticketId} {conversationId} {sequence} />{/snippet}
  </ConversationItem>
{:else}
  <TicketLinkRow {ticketId} title={ticketTitle} label={`${action} ${fieldLabel}`}
    icon={decision === null ? "ticket" : decision === "approve" ? "check" : "send-back"}
    kind={decision === null ? "proposal_filed" : "proposal_decided"} />
{/if}
