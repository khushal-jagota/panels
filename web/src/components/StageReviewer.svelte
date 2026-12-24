<script lang="ts">
  import type { TicketDetail } from "../lib/types";
  import { holderFromValue, holderOptionsFor, holderValue, ownAgentValue } from "../lib/ceilingHolder";
  import { ticketModels } from "../lib/conversation/ticketModels";
  import ReviewerPopover from "./ReviewerPopover.svelte";

  let { stage, stageLabel, detail, pending, save }: {
    stage: string;
    stageLabel: string;
    detail: TicketDetail;
    pending: boolean;
    save: (body: Record<string,unknown>) => Promise<unknown>;
  } = $props();

  const manager = $derived(detail.manager_id ? {id:detail.manager_id, title:detail.manager_title || "Manager"} : null);
  const reviewer = $derived(detail.stage_reviewers?.[stage]);
  const people = $derived(holderOptionsFor(manager, pending && reviewer?.kind !== "agent" ? reviewer : null));
  const readModels = ticketModels(() => detail);
  let original: TicketDetail["stage_reviewers"];
</script>

{#if reviewer !== undefined}
  <div class="stage-reviewer">
    <ReviewerPopover {stage} {stageLabel} saved={reviewer ? holderValue(reviewer) : "none"}
      options={pending ? people.slice(0, 2) : [{value:"none",label:"No review"}, ...people]} startAgent={ownAgentValue(detail)} {readModels}
      noteKey={`${detail.id}:${stage}:${pending ? detail.pending_proposal?.proposal_id : ""}`} savedNote={detail.review_notes?.[stage]}
      onopen={() => { original = detail.stage_reviewers; }}
      save={(value, note) => save({
        stage_reviewers: { [stage]: value === "none" ? null : holderFromValue(value) },
        expected_stage_reviewers: original,
        ...(note ? { review_note: note } : {})
      })} />
  </div>
{/if}

<style>
  /* A Ticket step and the Review card use this one key. */
  .stage-reviewer { display:flex; flex:none; }
  .stage-reviewer :global(.reviewer-key) {
    font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); gap:var(--cv-s2); padding:0 var(--list-pad,var(--cv-s3)) 0 var(--cv-s3);
    color:var(--cv-narration-ink); border:0; border-radius:var(--cv-r-lg); transition:background-color var(--cv-dur-fast) var(--cv-ease-out),color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .stage-reviewer :global(.reviewer-key .label) { color:var(--cv-system-ink); }
  .stage-reviewer :global(.reviewer-key:is(:hover,.is-open,:active)) { background:var(--control-approver-fill-hover); color:var(--control-lit-ink); }
  .stage-reviewer :global(.reviewer-key:is(:hover,.is-open,:active) .label) { color:color-mix(in srgb,var(--control-lit-ink) 78%,transparent); }
  .stage-reviewer :global(.reviewer-key:active) { background:color-mix(in srgb,var(--control-approver-fill-hover) 84%,black); }
</style>
