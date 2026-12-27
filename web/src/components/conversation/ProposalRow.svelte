<script lang="ts">
  /** A proposal that this agent filed, or its decision on one. A press opens the filed proposal
   *  under the line. Without its text, the line is a link to the Ticket. */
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
  let open = $state(false);
  const action = $derived(decision === null ? "Proposed" : decision === "approve" ? "Approved" : "Sent back");
</script>

{#snippet proposal()}<FiledProposal {ticketId} {conversationId} {sequence} />{/snippet}

<ConversationItem icon={decision === null ? "ticket" : decision === "approve" ? "check" : "send-back"}
  label={`${action} ${fieldLabel}`} preview={ticketTitle}
  href={opens ? undefined : workspaceAddress({ kind: "ticket", id: ticketId })}
  details={opens ? proposal : undefined} {open} onToggle={() => (open = !open)}
  data-conversation-row={decision === null ? "proposal_filed" : "proposal_decided"} />
