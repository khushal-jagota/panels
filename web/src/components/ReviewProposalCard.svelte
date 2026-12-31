<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { isBrokenTicket } from "../lib/ticketIntegrity";
  import LoadingShape from "./LoadingShape.svelte";
  /** One waiting proposal, as a card.
   *
   * This is the ask itself — the Ticket's title, its recap,
   * the approval control, and the line for the Worker — and nothing about a queue. It is
   * named by the shared queue's exact proposal identity, and it fetches its detail and the
   * Worker-type manifest itself, so a caller only has to know which decision it
   * wants shown. Everything about *which* decision is current — walking, skipping,
   * keyboard shortcuts — belongs to the caller.
   *
   * The Review screen (`ReviewRoute`) mounts the card.
   */
  import { untrack, type Snippet } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { mutateJson } from "../lib/mutate";
  import { takeFromReview } from "../lib/review/ownActs";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import { queries } from "../lib/queryCatalogue";
  import { buildLifecycle, canSendBack, isCommandStage } from "../lib/lifecycle";
  import { reviewProposalIdentity, reviewProposalDetailMatches } from "../lib/navigation/presentation";

  import { fetchJson } from "../lib/api";
  import type { NavigationReviewProposalItem, Principal, TicketDetail } from "../lib/types";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import InlineEdit from "./InlineEdit.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import { proposalNote, proposalNoteKey } from "../lib/review/proposalState";
  import { errorCode } from "../lib/ui";
  import type { EndedPart } from "../lib/review/endedPart";
  import { reviewerLabel } from "../lib/ceilingHolder";
  import WorkerProposalCard from "./WorkerProposalCard.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import DraftComposer from "./conversation/DraftComposer.svelte";
  import type { PendingAttachment } from "../lib/conversation/attachmentUploads/contracts";
  import { voiceNoteInBox } from "../lib/conversation/voiceNotes.svelte";

  let {
    identity,
    ticketId,
    field,
    title = null,
    onSkip,
    onResolved,
    footer,
    decisionActions,
    embedded = false,
    composerOnly = false,
    text,
    onText,
    newVersion = false,
    ended
  }: {
    identity: NavigationReviewProposalItem;
    embedded?: boolean;
    /** Show only the note and the decisions, for the artifact view's composer slot. */
    composerOnly?: boolean;
    /** What the card showed before, for a version that the server no longer has. */
    text?: TicketDetail;
    onText?: (detail: TicketDetail) => void;
    /** An older version stands above it. */
    newVersion?: boolean;
    /** The proposal no longer waits here. `newVersion`: a newer one stands below. */
    ended?: EndedPart & { newVersion: boolean };
    /** The Ticket whose proposal this is. */
    ticketId: string;
    /** The Ticket field the proposal is filed against. */
    field: string;
    /** The queue's own title for the Ticket, shown only when the detail cannot be
     *  fetched. A caller without one omits it. */
    title?: string | null;
    /** Given, the card carries its own Skip control. */
    onSkip?: () => void;
    /** The decision has left the queue: approved, sent back, or found already
     *  gone. Fires at most once per proposal. `waits`: the decision is saved here
     *  and the server does not have it yet. */
    onResolved?: (waits: boolean) => void;
    /** Rendered under the card, only once the ask itself is on screen. */
    footer?: Snippet;
    /** The queue's own Skip / Open ticket, placed in the decision card's action row. */
    decisionActions?: Snippet;
  } = $props();

  let revisionUploads = $state<PendingAttachment[]>([]);
  let attachmentReadBusy = $state(false);
  let decisionKey = $state<string | null>(null);

  let resolvedAnnounced = false;

  // The Ticket behind the proposal on screen. The key follows the Ticket, so
  // moving to the next ask switches the query rather than re-opening a handle.
  const reviewQueueQuery = createQuery(() => queries.reviewQueue());

  const detail = createQuery(() => queries.workspaceTicket(ticketId));
  let healthyDetail = $derived(detail.data && !isBrokenTicket(detail.data) ? detail.data : undefined);
  // The last read that matched this proposal. A decision refreshes the Ticket, which then no
  // longer has the proposal: the card is done, not loading, so it keeps what it showed until
  // the queue moves on. Only a card that never matched waits behind the placeholder.
  let shownDetail = $state.raw<TicketDetail | undefined>(untrack(() => text));
  $effect(() => {
    if (!healthyDetail || isStale(healthyDetail)) return;
    shownDetail = healthyDetail;
    const shown = healthyDetail;
    untrack(() => onText?.(shown));
  });
  let cardDetail = $derived(healthyDetail && !isStale(healthyDetail) ? healthyDetail : shownDetail);

  // A failed read never replaces the text. The top line then offers Refresh.
  const readError = $derived(cardDetail ? null : detail.error);
  let currentKey = $derived(reviewProposalIdentity(identity));
  // The read of the card does not say who decided.
  const decided = createQuery(() => ({
    queryKey: ["review-decided", currentKey],
    queryFn: () => fetchJson<{ decision: { decision: string; proposal_id: number | null; actor: Principal; actor_label: string | null } | null }>(`/api/tickets?id=${encodeURIComponent(ticketId)}&detail=full`),
    enabled: Boolean(ended && !ended.newVersion && healthyDetail && isStale(healthyDetail)),
    meta: { followsChangeStream: false },
  }));
  const endedWords = $derived.by(() => {
    if (ended?.newVersion) return "The Worker filed a new version. It is below.";
    if (errorCode(detail.error) === "not_found") return "This task was deleted.";
    if (!healthyDetail) return "This no longer waits for you.";
    if (healthyDetail.manager_archived_at != null) return "This task was archived with its Manager.";
    if (healthyDetail.is_backlogged) return "This task was saved for later.";
    // A move to another Reviewer gives the same proposal a new ID.
    const reviewer = healthyDetail.pending_proposal?.field === field ? healthyDetail.stage_reviewers?.[healthyDetail.stage] : null;
    if (reviewer && reviewer.kind !== "owner") return `${reviewerLabel(reviewer)} reviews this now.`;
    if (isStale(healthyDetail)) {
      const last = decided.data?.decision;
      if (last?.proposal_id !== identity.proposal_id) return "This no longer waits for you.";
      const approved = last.decision === "approve";
      if (last.actor.kind === "owner") return approved ? "You approved this on another device." : "You sent this back on another device.";
      return `${last.actor_label ?? reviewerLabel(last.actor)} ${approved ? "approved this" : "sent this back"}.`;
    }
    return "This no longer waits for you.";
  });
  let ticketHref = $derived(workspaceAddress({ kind: "ticket", id: ticketId }));

  let lc = $derived(cardDetail?.workflow ? buildLifecycle(cardDetail.workflow) : null);
  // Approving here sets the next ceiling, so the reviewer gets the same choice of holder
  // the Ticket page offers, including handing the Ticket back to its own Manager.
  let reviewManager = $derived(
    cardDetail?.manager_id
      ? {
          id: cardDetail.manager_id,
          title: cardDetail.manager_title || "Manager"
        }
      : null
  );
  // Approve is this screen's primary action, so the mic is only an affordance on the revision box.
  const voice = voiceNoteInBox(() => cardDetail?.pending_proposal ? proposalNoteKey(ticketId, cardDetail.pending_proposal) : null);

  let manifestMissingWorkerType = $derived(Boolean(healthyDetail && !healthyDetail.workflow));

  let waitingForDetail = $derived(!readError && !cardDetail && ((detail.isFetching && !healthyDetail) || Boolean(healthyDetail && !manifestMissingWorkerType && isStale(healthyDetail))));

  /** The field to accept against, or null when this Ticket's Worker type has no
   *  such field — the decision is then not a Ticket field at all. */
  let acceptField = $derived(lc?.fieldIds.includes(field) ? field : null);

  function isStale(ticketDetail: TicketDetail): boolean {
    return !reviewProposalDetailMatches(identity,ticketDetail) || ticketDetail.pending_proposal?.field !== field;
  }

  function currentIdentity(): boolean {
    const queue = reviewQueueQuery.data;
    return Boolean(
      queue?.available &&
        queue.entries.some(
          (entry) => entry.kind === "ticket" && entry.proposal !== null && entry.proposal.identity === currentKey,
        ),
    );
  }

  function requireVisibleProposal(): void {
    if (!currentIdentity() || !healthyDetail || isStale(healthyDetail)) throw new Error("the visible proposal changed; read it again before accepting");
  }

  async function write(path: string, options: Parameters<typeof mutateJson>[1]): Promise<unknown> {
    requireVisibleProposal();
    return mutateJson(path,{...options});
  }

  /** One announcement per proposal, whichever way it left the queue. */
  async function announceResolved(waits = false): Promise<void> {
    if (resolvedAnnounced) return;
    resolvedAnnounced = true;
    onResolved?.(waits);
  }

  $effect(() => {
    if (currentKey !== decisionKey) {
      decisionKey = currentKey;

      resolvedAnnounced = false;
    }
  });

  let reconciledMismatch: string | null = null;
  $effect(() => {
    const loaded = healthyDetail;
    if (!loaded || detail.isFetching || !isStale(loaded)) return;
    const mismatch = JSON.stringify([currentKey,loaded.pending_proposal?.field,loaded.pending_proposal?.created_at,loaded.pending_proposal?.proposal_id]);
    if (reconciledMismatch === mismatch) return;
    reconciledMismatch = mismatch;
    // Detail can be behind or ahead. Only the shared queue can settle membership.
    void detail.refetch().then(({ data }) => {
      if (data && !isBrokenTicket(data) && isStale(data)) return reviewQueueQuery.refetch();
    }).catch(() => undefined);
  });

  function saveTitle(raw: string): Promise<unknown> {
    return write(`/api/tickets/${ticketId}`, {
      method: "PATCH",
      body: { title: raw }
    });
  }


</script>

<!-- The queue's own actions about this item: Open ticket and Skip (when the queue gives it). -->
{#snippet queueActions()}
  <Button variant="ghost" data-open-ticket {...shortcutAttributes("openTicket")} href={ticketHref}>Open task</Button>
  {#if onSkip}
    <Button variant="ghost" data-skip="" {...shortcutAttributes("skip")} onclick={onSkip}>Skip</Button>
  {/if}
{/snippet}

{#if waitingForDetail}
  <div class="approval-loading" role="status" aria-busy="true" aria-label="Loading approval"><LoadingShape /></div>
{:else if readError}
  <div>
    <ErrorLine error={readError} />
    {#if title !== null}<div class="quiet-line">{linkLabels(title)}</div>{/if}
    {#if embedded}{:else if decisionActions}{@render decisionActions()}{:else}
    <div class="review-card-actions">{@render queueActions()}</div>
    {/if}
  </div>
{:else if healthyDetail && manifestMissingWorkerType}
  {@const ticketDetail = healthyDetail}
  <div data-review-manifest-error>
    <ErrorLine
      error={{ code: "invalid_workflow", message: "This task’s steps can’t load." }}
    />
    {#if embedded}{:else if decisionActions}{@render decisionActions()}{:else}
    <div class="review-card-actions">{@render queueActions()}</div>
    {/if}
  </div>
{:else if cardDetail}
  {@const ticketDetail = cardDetail}
  {#if !isStale(ticketDetail)}
    <div
      data-proposal-identity={currentKey}
      class="modern-review-content"
      data-review-card
      data-review-item-type="proposal"
      data-ticket-id={ticketId}
      data-field={field}
    >
      {#if !embedded}
      <div class="review-ticket-decision-line">{@render queueActions()}</div>

      <div class="review-ticket-heading">
        <div class="review-ticket-heading-main">
          <div class="review-ticket-title">
            <InlineEdit
              value={identity.title}
              placeholder="Untitled"
              onSave={(raw) => saveTitle(raw)}
            />
          </div>
          {#if ticketDetail.recap}
            <div class="review-recap" data-recap>
              <MarkdownBlock text={ticketDetail.recap} />
            </div>
          {/if}
        </div>
      </div>

      {/if}
      <div>
        {#if acceptField}
          {#if lc && ticketDetail.pending_proposal}
            {#key `${ticketDetail.pending_proposal.field}:${ticketDetail.pending_proposal.created_at}:${ticketDetail.pending_proposal.proposal_id}:${lc.workerType}:${lc.stageOrder.join(",")}:${lc.ceilingRange.join(",")}`}
            <WorkerProposalCard {ticketId} conversationId={ticketDetail.conversation_id} proposal={ticketDetail.pending_proposal} lifecycle={lc} stage={ticketDetail.stage}
              ceiling={ticketDetail.ceiling} holder={ticketDetail.ceiling_holder} manager={reviewManager} briefDetail={ticketDetail}
              canReturn={canSendBack(ticketDetail)}
              onAccept={announceResolved}
              onScope={async (body) => { await takeFromReview(`proposal:${ticketId}`, () => write(`/api/tickets/${ticketId}`, { method:"PATCH", body })); }}
              {newVersion} ended={ended && { words: endedWords, ...ended }}
              onReturn={announceResolved}
              {revisionEditor} {composerOnly} bind:revisionUploads bind:attachmentReadBusy holdDecisions={voice.state.phase !== "idle"} />
            {/key}
          {:else if decisionActions}{@render decisionActions()}
          {/if}
        {:else if decisionActions}{@render decisionActions()}
        {/if}
      </div>

      {#snippet revisionEditor(flashDecisions: () => void, askingForNote: boolean, note: ReturnType<typeof proposalNote>, answersTile: Snippet | undefined)}
        <!-- The note goes with the explicit decision. Enter flashes the decision buttons and
             Shift+Enter adds a line; the field never chooses Send back or Approve. Spoken words append to the note. -->
        <div class="review-revise" data-review-revision>
          <DraftComposer
            draftKey={`proposal:${ticketId}:${cardDetail?.pending_proposal?.proposal_id}`}
            uploadDestination={{ kind: "ticket", id: ticketId, expected_conversation_id: cardDetail?.conversation_id ?? null }}
            bind:uploads={revisionUploads}
            bind:value={note.text}
            bind:intakeBusy={attachmentReadBusy}
            attachmentsHidden={isCommandStage(cardDetail)}
            beforeAttachments={answersTile}
            placeholder={askingForNote ? "Add a note to send back" : "Add a note…"}
            inputAttributes={{ "data-review-revision-input": "" }}
            onsubmit={flashDecisions}
            {voice}
          />
        </div>
      {/snippet}
    </div>

    {@render footer?.()}
  {/if}
{/if}

<!-- While the approval loads or is being refreshed, the queue's own actions (Skip, Open ticket)
     stay at hand at the right: they never wait on the proposal. -->
{#if !readError && !cardDetail && (!healthyDetail || (!manifestMissingWorkerType && isStale(healthyDetail)))}
  <div class="review-card-actions">
    {#if embedded}{:else if decisionActions}{@render decisionActions()}{:else}{@render queueActions()}{/if}
  </div>
{/if}

<style>
  .approval-loading { height:160px; }
  /* An error state's actions about the queue sit at the right, like every button row. */
  .review-card-actions { display:flex; align-items:center; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-3); }
</style>
