<script lang="ts">
  /** The proposal under its line in the chat, as it was filed. The home says which files it opens
   *  and whether it waits. While it waits, it has the decisions of the Ticket page. */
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
  import ResourceState from "../../ResourceState.svelte";
  import WorkerProposalCard from "../../WorkerProposalCard.svelte";

  let { ticketId, conversationId, sequence }: { ticketId: string; conversationId: string; sequence: number } = $props();

  const filed = createQuery(() => queries.filedProposal(ticketId, conversationId, sequence));
  const ticket = createQuery(() => queries.workspaceTicket(ticketId));
  const detail = $derived(ticket.data && !isBrokenTicket(ticket.data) ? ticket.data : undefined);
  const lifecycle = $derived(ticketSection(detail, detail?.workflow)?.lifecycle);
  const waiting = $derived(filed.data && detail?.pending_proposal?.proposal_id === filed.data.proposal_id ? detail.pending_proposal : null);
  const card = $derived(filed.data && (filed.data.card ?? card_of_text(filed.data.value)));
  const missing = $derived(filed.data?.files_without_copy ?? []);
  const manager = $derived(detail?.manager_id ? { id: detail.manager_id, title: detail.manager_title || "Manager" } : null);
</script>

<div class="cv-item-words filed-proposal" data-artifact-origin={waiting ? "proposal" : undefined}
  data-answers-scope={waiting ? proposalAnswers(ticketId, waiting) : undefined} data-conversation-filed-proposal>
  <ResourceState shape="block" error={filed.error} loading={filed.isLoading} hasData={card !== undefined} loadingText="Loading proposal...">
    {#if card}
      {#key card.structure}
        {#if filed.data?.draft}<DraftMessage {ticketId} draftId={filed.data.draft} {card} settled={!waiting} />{:else}<ProposalCard {card} />{/if}
      {/key}
      {#if missing.length}
        <p class="page-meta missing" data-files-without-copy>No copy was kept of {missing.join(", ")}. The file can be different now, so it has no link here.</p>
      {/if}
    {/if}
  </ResourceState>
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
  .missing { margin:var(--space-2) 0 0; }
  .decision { padding: var(--cv-s1) var(--cv-s3) var(--cv-s3) var(--cv-s5); }
</style>
