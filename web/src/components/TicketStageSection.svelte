<script lang="ts">
  import type { ComponentProps, Snippet } from "svelte";
  import "./pageKit/pageList.css";
  import WorkerProposalCard from "./WorkerProposalCard.svelte";
  import { proposalContentIdentity } from "../lib/review/proposalState";
  import StageMark from "./StageMark.svelte";
  import { fold } from "../lib/motion/fold";
  import TicketFieldBody from "./TicketFieldBody.svelte";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import type { TicketFieldApproval } from "../lib/types";
  import type { FieldStageVisualState } from "../lib/ui";
  import { fieldIsPassedFor, fieldLabelFor, gatingFieldFor, type Lifecycle } from "../lib/lifecycle";

  let {
    name, value, ticketId, draft, ticketStage, approval, lifecycle = null, stageState = "upcoming",
    runLabel, proposalCard, work, onSaveValue
  }: {
    name: string;
    value?: string;
    ticketId?: string;
    draft?: InlineEditDraft;
    ticketStage: string;
    approval?: TicketFieldApproval;
    lifecycle?: Lifecycle | null;
    stageState?: FieldStageVisualState;
    runLabel?: string | null;
    proposalCard?: ComponentProps<typeof WorkerProposalCard>;
    work?: Snippet;
    onSaveValue?: (raw: string, replaced: string) => Promise<unknown>;
  } = $props();

  const proposal = $derived(proposalCard?.proposal);
  const proposalKey = $derived(proposal ? proposalContentIdentity(proposal) : null);
  let card = $state<ReturnType<typeof WorkerProposalCard>>();
  const approvalLabel = $derived(approval?.method === "explicit_accept" && approval.principal?.kind === "manager"
    ? "Approved by Manager" : approval?.display_label);
  const current = $derived(gatingFieldFor(lifecycle, ticketStage) === name);
  const passed = $derived(fieldIsPassedFor(lifecycle, name, ticketStage));
  // Only a change to this step's current state resets the reader's choice.
  let open = $derived(current);
  const bodyId = $props.id();
  // Mount field editors on first use and keep them through the closing animation.
  let visited = $state(false);
  $effect(() => { if (open && !current) visited = true; });
</script>

<section class="list-card" class:open class:review={!!proposal} data-field={name} data-stage-state={stageState}
  data-worker-live-card={current || undefined}>
  <div data-approval-block={proposal ? "" : undefined} data-proposal-id={proposal?.proposal_id}
    inert={!!proposal && card?.stepHeader.inert}>
    <div class="step-heading">
      <button type="button" class="page-line page-heading step disclosure-row" class:current aria-expanded={open}
        aria-controls={bodyId} onclick={() => open = !open}>
        <span class="page-slot"><StageMark state={stageState} /></span>
        <span class="page-name">{fieldLabelFor(lifecycle, name)}</span>
        {#if !proposal && (approvalLabel || runLabel)}
          <span class="page-meta">{approvalLabel || runLabel}</span>
        {/if}
      </button>
      {#if proposal && card}{@render card.stepHeader.approver()}{/if}
    </div>
    {#if proposal && card}{@render card.stepHeader.picker()}{/if}
    <div class="page-fold" class:open inert={!open} id={bodyId} use:fold={{ open, contentKey: proposalKey }}>
      <div class="step-body">
        {#if proposalCard}
          {#key proposalKey}
            <WorkerProposalCard {...proposalCard} step bind:this={card} />
          {/key}
        {:else if current && work}
          {@render work()}
        {:else if open || visited}
          <div class="detail" class:page-meta={!passed}>
            <TicketFieldBody {ticketId} {name} {value} {draft} emptyText="Not written yet."
              editable={passed} onSave={onSaveValue} />
          </div>
        {/if}
      </div>
    </div>
  </div>
</section>

<style>
  :global(.list-card) + .list-card { margin-top:var(--cv-s1); }
  .list-card.review.open { background:var(--cv-surface); }
  /* The picker has an external trigger. Its empty line must take no height. */
  [data-approval-block] > :global(div:has(> [data-ceiling-picker])) { display:flex; }
  .step-heading { display:flex; gap:var(--rail-bubble-gap); }
  /* Include the last child's margin in the height that the fold measures. */
  .step-body { display:flow-root; }
  .step { flex:1; }
  .current .page-name { font-weight:var(--cv-weight-label); color:var(--cv-narration-ink); }
  .step .page-meta { flex-shrink:0; max-width:50%; text-align:right; }
  .detail { padding:var(--section-pad) var(--list-pad) var(--section-pad) var(--list-inset); }
  @media (max-width:359px) { .step .page-meta { font-size:var(--cv-type-caption); } }
</style>
