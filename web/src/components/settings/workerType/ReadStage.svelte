<script lang="ts">
  import { PAIRED, WORKER_STATUS_LABEL } from "../../../../../server/tickets/logic/status_presentation";
  import type { WorkerTypeRecordStage } from "../../../lib/types";
  import PackageSection from "../../packages/PackageSection.svelte";
  import { proposalText } from "../../../lib/packages/proposal";
  import { sampleValues } from "../../../lib/proposalCard/exampleValues";
  import { design_of } from "../../../../../server/tickets/logic/proposal_parts/contracts.ts";
  import ProposalCard from "../../proposalCard/ProposalCard.svelte";
  import PackageText from "../../packages/PackageText.svelte";
  import StageParts from "./StageParts.svelte";
  import StageQuestions from "./StageQuestions.svelte";

  /* An open stage that nobody can edit. `stage` is absent for the text that every stage gets. */
  let { stage, guidance }: { stage?: WorkerTypeRecordStage; guidance: string } = $props();
  /** Regular Staff writes this on the last stage of each type. Any other words there must show. */
  const LAST_WORDS = "Finished.";
  const says = $derived(stage?.is_terminal && guidance.trim() !== LAST_WORDS && guidance.trim() !== "");
  const id = $props.id();
  let open = $state(false);
  /** A package holds the HTML of a card itself, and a card reads its HTML from an address. */
  const own = $derived(stage ? design_of(stage) : null);
  const design = $derived(own && "html" in own ? { html: `data:text/html,${encodeURIComponent(own.html)}` } : own);
  const asked = $derived(stage?.review_questions ?? []);
</script>

{#snippet owner()}<span class="stage-owner">{stage?.ownership_mode === "worker" ? WORKER_STATUS_LABEL : PAIRED}</span>{/snippet}
{#snippet text()}<PackageText text={guidance} />{/snippet}
{#snippet questions()}<StageQuestions questions={asked} />{/snippet}
{#snippet proposal()}
  {#if stage?.structure}
    {@const structure = stage.structure}
    <section class="proposal">
      <h3>Proposal</h3>
      <div class="ground">
        {#key stage}
          <svelte:boundary>
            <div class="paper">
              <ProposalCard card={{ structure, values: sampleValues(structure, 2), design, edited_at: null }} />
            </div>
            {#snippet failed()}<p class="paper">The sample card is unavailable.</p>{/snippet}
          </svelte:boundary>
        {/key}
        <PackageSection {id} title="Staff instructions" nested {open} onToggle={() => open = !open}>
          <pre>{proposalText(structure, stage.design)}</pre>
        </PackageSection>
      </div>
    </section>
  {/if}
{/snippet}
<StageParts last={proposal} name={stage?.label ?? "Across the workflow"} ended={stage?.is_terminal} afterEnd={says || (stage?.is_terminal && asked.length > 0)} aside={stage && !stage.is_terminal ? owner : undefined} guidance={text} questions={asked.length ? questions : undefined} />

<style>
  .stage-owner { flex:none; color:var(--tone-tertiary); font-size:var(--type-small); }
  .proposal { margin-top:var(--space-5); }
  h3 { margin:0 0 var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); }
  .ground { padding:var(--space-3) var(--space-3) 0; border-radius:var(--page-card-radius); background:var(--stage-ground); }
  .paper { --card-bleed:var(--page-card-pad); padding:var(--page-card-pad); border-radius:var(--page-card-radius); background:var(--page-card-fill); overflow-wrap:anywhere; }
  pre { margin:0; color:var(--tone-secondary); white-space:pre-wrap; overflow-wrap:anywhere; font:var(--type-code)/1.6 var(--font-mono); }
  @media (max-width:720px) { h3 { margin-left:var(--stage-label-indent, var(--page-card-pad)); } }
  /* No file viewer stands around a sample. */
  .paper :global(.sp-open) { display:none; }
</style>
