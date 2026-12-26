<script lang="ts">
  /** The proposal under its line in the chat. The text is the one that was filed. While it waits,
   *  it has the decisions of the Ticket page. The Ticket holds the card of parts of a proposal
   *  that waits or that ended a stage; a replaced one shows as its plain text. */
  import { createQuery } from "@tanstack/svelte-query";
  import { is_brief_field } from "../../../../../server/shared/workflow";
  import { card_of_text } from "../../../../../server/tickets/logic/proposal_parts/contracts.ts";
  import { isBrokenTicket } from "../../../lib/ticketIntegrity";
  import { proposalAnswers } from "../../../lib/htmlAnswersKept.svelte";
  import { canSendBack } from "../../../lib/lifecycle";
  import { queries } from "../../../lib/queryCatalogue";
  import { proposalContentIdentity } from "../../../lib/review/proposalState";
  import { ticketSection } from "../../../lib/ticketSection";
  import BriefConfiguration from "../../BriefConfiguration.svelte";
  import DraftMessage from "../../drafts/DraftMessage.svelte";
  import ProposalCard from "../../proposalCard/ProposalCard.svelte";
  import WorkerProposalCard from "../../WorkerProposalCard.svelte";

  let { ticketId, fieldLabel, text, filedAt }: { ticketId: string; fieldLabel: string; text: string; filedAt: number } = $props();

  const ticket = createQuery(() => queries.workspaceTicket(ticketId));
  const detail = $derived(ticket.data && !isBrokenTicket(ticket.data) ? ticket.data : undefined);
  const lifecycle = $derived(ticketSection(detail, detail?.workflow)?.lifecycle);
  /** An agent can file the same text again. The line of the earlier filing is older than the one that waits. */
  const waiting = $derived(detail?.pending_proposal?.body === text && filedAt >= detail.pending_proposal.created_at ? detail.pending_proposal : null);
  const field = $derived(detail?.workflow?.fields.find(({ label }) => label === fieldLabel)?.id);
  const result = createQuery(() => ({
    ...queries.workspaceTicketField(ticketId, field ?? ""),
    enabled: field !== undefined && !waiting
  }));
  /** A send back copies the linked files, so the links in the Ticket's text move to the copies. */
  const withoutFolders = (body: string) => body.replace(/\/files\/tickets\/[^\s()<>"']+\//g, "");
  const settled = $derived(!waiting && result.data?.value !== undefined && withoutFolders(result.data.value) === withoutFolders(text) ? result.data : undefined);
  const card = $derived((waiting ?? settled)?.card ?? card_of_text(text));
  const draft = $derived((waiting ?? settled)?.draft);
  const manager = $derived(detail?.manager_id ? { id: detail.manager_id, title: detail.manager_title || "Manager" } : null);
</script>

<div class="cv-item-words filed-proposal" data-artifact-origin={waiting ? "proposal" : undefined}
  data-answers-scope={waiting ? proposalAnswers(ticketId, waiting) : undefined} data-conversation-filed-proposal>
  {#key card.structure}
    {#if draft}<DraftMessage {ticketId} draftId={draft} {card} settled={!waiting} />{:else}<ProposalCard {card} />{/if}
  {/key}
</div>
{#if waiting && detail && lifecycle && !detail.manager_archived_at}
  <div class="decision">
    {#if is_brief_field(waiting.field) && detail.employee_configuration_editable}<BriefConfiguration {detail} />{/if}
    {#key proposalContentIdentity(waiting)}
      <WorkerProposalCard composerOnly {ticketId} conversationId={detail.conversation_id} proposal={waiting} {lifecycle}
        stage={detail.stage} ceiling={detail.ceiling} holder={detail.ceiling_holder} {manager} briefDetail={detail}
        canReturn={canSendBack(detail)} onAccept={async () => {}} onReturn={async () => {}} />
    {/key}
  </div>
{/if}

<style>
  .filed-proposal :global(.markdown) { font-size: inherit; line-height: inherit; color: inherit; }
  .filed-proposal.filed-proposal :global(.markdown :is(strong, b)) { color: inherit; }
  .decision { padding: var(--cv-s1) var(--cv-s3) var(--cv-s3) var(--cv-s5); }
</style>
