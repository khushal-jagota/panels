<script lang="ts">
  import { reviewDone, holderValue, reviewerLabel } from "../lib/ceilingHolder";
  import ReviewerFace from "./ReviewerFace.svelte";
  import ReviewerName from "./ReviewerName.svelte";
  import { linkLabels } from "../lib/markdownLinks";
  import { BACKLOGGED, approvalLabel as labelForApproval } from "../../../server/tickets/logic/status_presentation";
  import { untrack, type ComponentProps, type Snippet } from "svelte";
  import { kept } from "../lib/keptPage.svelte";
  import "./pageKit/pageList.css";
  import { timingProgress } from "../lib/motion/timings";
  import { card_of_text } from "../../../server/tickets/logic/proposal_parts/contracts.ts";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import WorkerProposalCard from "./WorkerProposalCard.svelte";
  import ProposalCard from "./proposalCard/ProposalCard.svelte";
  import DraftMessage from "./drafts/DraftMessage.svelte";
  import { proposalAnswers } from "../lib/htmlAnswersKept.svelte";
  import { proposalContentIdentity } from "../lib/review/proposalState";
  import TicketMark from "./TicketMark.svelte";
  import PageIcon from "./pageKit/PageIcon.svelte";
  import { railMark } from "../lib/railMark";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import ItemIcon from "./conversation/items/ItemIcon.svelte";
  import StageMark from "./StageMark.svelte";
  import { fold } from "../lib/motion/fold";
  import TicketFieldBody from "./TicketFieldBody.svelte";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import type { TicketDetail, TicketFieldApproval } from "../lib/types";
  import type { FieldStageVisualState } from "../lib/ui";
  import { fieldIsPassedFor, fieldLabelFor, finalApprovalFor, gatingFieldFor, type Lifecycle } from "../lib/lifecycle";

  let {
    name, value, ticketId, draft, ticketStage, approval, note, lifecycle = null, stageState = "upcoming", archived = false,
    live, reviewer, afterFail, proposalCard, work, reviews = [], onOpenReview, onSaveValue, onSaveParts
  }: {
    name: string;
    value?: string;
    ticketId?: string;
    draft?: InlineEditDraft;
    ticketStage: string;
    approval?: TicketFieldApproval;
    /** Why this proposal was sent back, with the files of the note as links. */
    note?: string;
    lifecycle?: Lifecycle | null;
    stageState?: FieldStageVisualState;
    live?: WorkItemTicketFacts;
    /** Archived with its Manager. A proposal stays to read, and nobody can decide it. */
    archived?: boolean;
    reviewer: Snippet;
    /** What the command of this stage does after a fail. */
    afterFail?: string | null;
    proposalCard?: ComponentProps<typeof WorkerProposalCard>;
    work?: Snippet;
    /** The conversations of the agents that reviewed this stage. */
    reviews?: NonNullable<TicketDetail["review_conversations"]>;
    onOpenReview?: (conversation_id: string) => void;
    onSaveValue?: (raw: string, replaced: string) => Promise<unknown>;
    /** The same for a result with parts, whose text has a line for each part. */
    onSaveParts?: (raw: string, replaced: string) => Promise<unknown>;
  } = $props();

  const proposal = $derived(proposalCard?.proposal);
  const proposalKey = $derived(proposal ? proposalContentIdentity(proposal) : null);
  let card = $state<ReturnType<typeof WorkerProposalCard>>();
  const approvalLabel = $derived(approval ? labelForApproval(approval, finalApprovalFor(lifecycle, lifecycle?.gatedStage[name] ?? "")) : null);
  const reviewedBy = $derived(approval?.method === "auto_accept" ? null : approval?.principal ?? null);
  const sentBack = $derived(approval?.method === "sent_back");
  const failed = $derived(approval?.method === "failed");
  const missing = $derived(approval?.sent_back?.files_without_copy ?? []);
  const reviewed = $derived(approval ? (failed ? "Failed" : approval.method !== "auto_accept" && !approval.principal ? "Reviewed" : approval.principal ? approvalLabel : reviewDone(null)) : null);
  const current = $derived(gatingFieldFor(lifecycle, ticketStage) === name);
  const passed = $derived(stageState === "completed" || fieldIsPassedFor(lifecycle, name, ticketStage));
  const chosen = kept<{ open: boolean; current: boolean; proposal: string | null } | null>(`stage:${untrack(() => name)}`, null);
  // A proposal that came since the person left opens its stage.
  if (untrack(() => chosen.value && chosen.value.proposal !== proposalKey)) chosen.value = null;
  const open = $derived(chosen.value?.current === current ? chosen.value.open : current);
  const bodyId = $props.id();

  function keepProse(_node: HTMLElement) {
    return { duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : timingProgress("state").duration };
  }

  let visited = $state(false);
  $effect(() => { if (open && !current) visited = true; });
</script>

<section class="list-card" class:open class:review={!!proposal} data-field={name} data-stage-state={stageState}
  data-worker-live-card={current || undefined}>
  <div data-approval-block={proposal ? "" : undefined} data-proposal-id={proposal?.proposal_id}
    inert={!!proposal && card?.stepHeader.inert}>
    <div class="step-heading">
      <button type="button" class="page-line page-heading step disclosure-row" class:current aria-expanded={open}
        title={passed ? approvalLabel : null} aria-controls={bodyId} onclick={() => chosen.value = { open: !open, current, proposal: proposalKey }}>
        <span class="page-slot">
          {#if live && archived}
            <span role="img" aria-label="Archived" title="Archived"><PageIcon name="box" /></span>
          {:else if live?.is_backlogged}
            <span role="img" aria-label={BACKLOGGED} title={BACKLOGGED}><PageIcon name="box" /></span>
          {:else if live?.blocked || live?.group==="blocked"}
            <span class="blocked" role="img" aria-label="Blocked" title="Blocked"></span>
          {:else if live && railMark(live)}
            <TicketMark ticket={live} />
          {:else if sentBack}
            <ItemIcon name="send-back" />
          {:else if failed}
            <StageMark state="errored" />
          {:else}
            <StageMark state={live ? "current-waiting" : stageState} />
          {/if}
        </span>
        <span class="page-name">{linkLabels(fieldLabelFor(lifecycle, name))}</span>
        {#if passed && reviewed}
          <span class="page-meta"><ReviewerName value={reviewedBy ? holderValue(reviewedBy) : "none"} name={reviewed} close after /></span>
        {/if}
      </button>
      {#if !passed}{@render reviewer()}{/if}
    </div>
    {#if proposal && card}{@render card.stepHeader.picker()}{/if}
    <div class="page-fold" class:open inert={!open} id={bodyId} use:fold={{ open, contentKey: proposalKey }}>
      <div class="step-body">
        {#if afterFail && !passed && !proposal}<p class="after-fail" data-after-fail>If it fails: {afterFail}</p>{/if}
        {#if proposal}
          <div class="proposal-prose" data-artifact-origin="proposal" data-answers-scope={proposalCard && proposalAnswers(proposalCard.ticketId, proposal)} out:keepProse>
            {#key proposalKey}
              {#if proposal.draft && ticketId}<DraftMessage {ticketId} draftId={proposal.draft} card={proposal.card} />{:else}<ProposalCard card={proposal.card ?? card_of_text(proposal.body)} />{/if}
            {/key}
          </div>
        {/if}
        {#if proposal && archived}
          <div class="undecided"></div>
        {:else if proposalCard}
          {#key proposalKey}
            <WorkerProposalCard {...proposalCard} step bind:this={card} />
          {/key}
        {:else if current && work}
          <div class="work">{@render work()}</div>
        {:else if open || visited}
          <div class="detail" class:page-meta={!passed}>
            {#if sentBack && note}
              <div class="note" data-sent-back-note><MarkdownBlock text={note} /></div>
            {/if}
            {#if missing.length}
              <p class="page-meta missing" data-files-without-copy>No copy was kept of {missing.join(", ")}. A link to it can open a newer file, or none.</p>
            {/if}
            <TicketFieldBody {ticketId} {name} {value} {draft} emptyText="Not written yet."
              approvalLabel={passed && !sentBack && !failed && !approval?.outcome ? approvalLabel : null} editable={passed && !sentBack && !failed} onSave={onSaveValue} onSaveParts={onSaveParts} />
          </div>
        {/if}
        {#if reviews.length}
          <div class="reviews">
            {#each reviews as { conversation_id, reviewer: agent } (conversation_id)}
              <button type="button" data-open-review={conversation_id} onclick={() => onOpenReview?.(conversation_id)}><ReviewerFace value={agent.id} size={18} />Open the review of {reviewerLabel(agent)}</button>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </div>
</section>

<style>
  :global(.list-card) + .list-card { margin-top:var(--cv-s1); }
  .list-card.review.open { background:var(--cv-surface); }
  [data-approval-block] > :global(div:has(> [data-ceiling-picker])) { display:flex; }
  .step-heading { display:flex; gap:var(--rail-bubble-gap); }
  .step-body { display:flow-root; position:relative; }
  .proposal-prose { --card-bleed:calc(var(--page-card-pad) + var(--border-hairline)); padding:var(--section-pad) calc(var(--page-card-pad) + var(--border-hairline)) 0 var(--list-inset); }
  .proposal-prose:global([inert]) { position:absolute; inset:0 0 auto; }
  .proposal-prose:global([inert]) ~ .work { visibility:hidden; }
  .step-body:has(> .detail) .proposal-prose:global([inert]) { display:none; }
  .undecided { height:var(--section-pad); }
  .step { flex:1; min-width:0; }
  .blocked { width:var(--space-2); height:var(--space-2); border-radius:var(--radius-pill); background:var(--accent-error); }
  .current .page-name { font-weight:var(--cv-weight-label); color:var(--cv-narration-ink); }
  .step .page-meta { flex-shrink:0; max-width:50%; text-align:right; }
  .reviews { display:flex; flex-wrap:wrap; gap:var(--space-1); padding:0 var(--list-pad) var(--section-pad) calc(var(--list-inset) - var(--space-2)); }
  .reviews button { display:inline-flex; align-items:center; gap:var(--space-1); min-height:32px; padding:0 var(--space-2); border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font:inherit; font-size:var(--type-small); cursor:pointer; }
  .reviews button:hover { color:var(--tone-strong); }
  .after-fail { margin:0; padding:var(--section-pad) var(--list-pad) 0 var(--list-inset); color:var(--tone-tertiary); }
  .missing { margin:0 0 var(--section-pad); }
  .note { margin-bottom:var(--section-pad); padding-left:var(--cv-s3); border-left:var(--border-strong) solid rgb(var(--lift-rgb) / 14%); color:var(--tone-secondary); }
  .work:not(:empty), .detail { padding:var(--section-pad) var(--list-pad) var(--section-pad) var(--list-inset); }
  @media (max-width:359px) { .step .page-meta { font-size:var(--cv-type-caption); } }
  @media (max-width:265px) { .step .page-name { font-size:var(--type-small); } }
</style>
