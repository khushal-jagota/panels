<script lang="ts">
  import type { WorkerTypeRecordStage } from "../../../lib/types";
  import { filing_instructions } from "../../../../../server/tickets/logic/proposal_parts/filing.ts";
  import { exampleValues } from "../../../lib/proposalCard/exampleValues";
  import ProposalCard from "../../proposalCard/ProposalCard.svelte";
  import PackageText from "../../packages/PackageText.svelte";
  import StageParts from "./StageParts.svelte";
  import StageQuestions from "./StageQuestions.svelte";

  /* An open stage that nobody can edit. `stage` is absent for the text that every stage gets. */
  let { stage, guidance }: { stage?: WorkerTypeRecordStage; guidance: string } = $props();
  /** Panels writes this on the last stage of each type. Any other words there must show. */
  const LAST_WORDS = "Finished.";
  const says = $derived(stage?.is_terminal && guidance.trim() !== LAST_WORDS && guidance.trim() !== "");
  const asked = $derived(stage?.review_questions ?? []);
</script>

{#snippet owner()}<span class="stage-owner">{stage?.ownership_mode === "worker" ? "Worker owned" : "Paired"}</span>{/snippet}
{#snippet text()}<PackageText text={guidance} />{/snippet}
{#snippet questions()}<StageQuestions questions={asked} />{/snippet}
{#snippet proposal()}
  {#if stage?.structure}
    {@const structure = stage.structure}
    <section class="proposal">
      <h3>Proposal</h3>
      <div class="paper">
        {#key stage}
          <ProposalCard card={{ structure, values: exampleValues(structure, undefined), design: stage.design ?? null, edited_at: null }} />
        {/key}
        <details>
          <summary>Worker instructions</summary>
          <pre>{filing_instructions(structure)}</pre>
        </details>
      </div>
    </section>
  {/if}
{/snippet}
<StageParts last={proposal} name={stage?.label ?? "Across the workflow"} ended={stage?.is_terminal} afterEnd={says || (stage?.is_terminal && asked.length > 0)} aside={stage && !stage.is_terminal ? owner : undefined} guidance={text} questions={asked.length ? questions : undefined} />

<style>
  .stage-owner { flex:none; color:var(--tone-tertiary); font-size:var(--type-small); }
  .proposal { margin-top:var(--space-5); }
  h3 { margin:0 0 var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); }
  .paper { --card-bleed:var(--page-card-pad); padding:var(--page-card-pad); border-radius:var(--page-card-radius); background:var(--page-card-fill); overflow-wrap:anywhere; }
  details { margin-top:var(--space-4); color:var(--tone-secondary); font-size:var(--type-small); }
  summary { cursor:pointer; }
  pre { margin:var(--space-3) 0 0; white-space:pre-wrap; font:var(--type-code)/1.6 var(--font-mono); }
  @media (max-width:720px) { h3 { margin-left:var(--stage-label-indent, var(--page-card-pad)); } }
</style>
