<script lang="ts">
  import type { WorkerTypeRecordStage } from "../../../lib/types";
  import MarkdownBlock from "../../MarkdownBlock.svelte";
  import StageParts from "./StageParts.svelte";
  import StageQuestions from "./StageQuestions.svelte";

  /* An open stage that nobody can edit. `stage` is absent for the text that every stage gets. */
  let { stage, guidance }: { stage?: WorkerTypeRecordStage; guidance: string } = $props();
  const asked = $derived(stage?.review_questions ?? []);
</script>

{#snippet owner()}<span class="stage-owner">{stage?.ownership_mode === "worker" ? "Worker owned" : "Paired"}</span>{/snippet}
{#snippet text()}<div class="stage-text"><MarkdownBlock text={guidance} quiet="" /></div>{/snippet}
{#snippet questions()}<StageQuestions questions={asked} />{/snippet}
<StageParts name={stage?.label ?? "Across the workflow"} ended={stage?.is_terminal} aside={stage && !stage.is_terminal ? owner : undefined} guidance={text} questions={asked.length ? questions : undefined} />

<style>
  .stage-owner { flex:none; color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
