<script lang="ts">
  import type { WorkerTypeRecordStage } from "../../../lib/types";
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
<StageParts name={stage?.label ?? "Across the workflow"} ended={stage?.is_terminal} afterEnd={says || (stage?.is_terminal && asked.length > 0)} aside={stage && !stage.is_terminal ? owner : undefined} guidance={text} questions={asked.length ? questions : undefined} />

<style>
  .stage-owner { flex:none; color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
