<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { approvalLabel as labelForApproval } from "../../../server/tickets/logic/status_presentation";
  import type { ComponentProps, Snippet } from "svelte";
  import "./pageKit/pageList.css";
  import { timingProgress } from "../lib/motion/timings";
  import MarkdownBlock from "./MarkdownBlock.svelte";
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
  const approvalLabel = $derived(approval ? labelForApproval(approval) : null);
  const current = $derived(gatingFieldFor(lifecycle, ticketStage) === name);
  const passed = $derived(fieldIsPassedFor(lifecycle, name, ticketStage));
  // Only a change to this step's current state resets the reader's choice.
  let open = $derived(current);
  const bodyId = $props.id();

  // The fold already clips and fades its contents. Keep only the prose in place
  // for the state change, so the new work never shows through the old text.
  function keepProse(_node: HTMLElement) {
    return { duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : timingProgress("state").duration };
  }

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
        <span class="page-name">{linkLabels(fieldLabelFor(lifecycle, name))}</span>
        {#if !proposal && (approvalLabel || runLabel)}
          <span class="page-meta">{linkLabels(approvalLabel || runLabel || "")}</span>
        {/if}
      </button>
      {#if proposal && card}{@render card.stepHeader.approver()}{/if}
    </div>
    {#if proposal && card}{@render card.stepHeader.picker()}{/if}
    <div class="page-fold" class:open inert={!open} id={bodyId} use:fold={{ open, contentKey: proposalKey }}>
      <div class="step-body">
        {#if proposal}
          <div class="proposal-prose" data-artifact-origin="proposal" out:keepProse>
            {#key proposalKey}
              <MarkdownBlock text={proposal.body} />
            {/key}
          </div>
        {/if}
        {#if proposalCard}
          {#key proposalKey}
            <WorkerProposalCard {...proposalCard} step bind:this={card} />
          {/key}
        {:else if current && work}
          <div class="work">{@render work()}</div>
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
  .step-body { display:flow-root; position:relative; }
  .proposal-prose { padding:var(--section-pad) calc(var(--page-card-pad) + var(--border-hairline)) 0 var(--list-inset); }
  /* Svelte makes the outgoing prose inert. Keep it above the new work without
     including it in the height that the fold measures. */
  .proposal-prose:global([inert]) { position:absolute; inset:0 0 auto; }
  .proposal-prose:global([inert]) ~ .work { visibility:hidden; }
  .step-body:has(> .detail) .proposal-prose:global([inert]) { display:none; }
  .step { flex:1; }
  .current .page-name { font-weight:var(--cv-weight-label); color:var(--cv-narration-ink); }
  .step .page-meta { flex-shrink:0; max-width:50%; text-align:right; }
  .detail { padding:var(--section-pad) var(--list-pad) var(--section-pad) var(--list-inset); }
  @media (max-width:359px) { .step .page-meta { font-size:var(--cv-type-caption); } }
</style>
