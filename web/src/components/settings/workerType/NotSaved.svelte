<script lang="ts">
  import { PlannerFetchError } from "../../../lib/api";
  import { fold } from "../../../lib/motion/fold";
  import { NO_CLEAR_ANSWER } from "../../../lib/settings/saveFailure";
  import type { ChoiceNote, Edit, WorkflowSaves } from "../../../lib/settings/workflowSaves.svelte";
  import { errorMessage } from "../../../lib/ui";
  import Button from "../../Button.svelte";

  /* The line under a part whose change did not save: what happened, and what the person can do. */
  let { saves, edit, note, head = false }: {
    saves: WorkflowSaves;
    edit?: Edit;
    note?: ChoiceNote;
    /** The line stands under the name of the stage, above its first part. */
    head?: boolean;
  } = $props();

  type Line = { text: string; actions: { label: string; run: () => void }[] };
  const line = $derived.by((): Line | null => {
    if (edit?.state === "failed") {
      const { error } = edit;
      const unclear = error instanceof PlannerFetchError && ["network", "bad_json", "revision_conflict"].includes(error.code);
      return { text: unclear ? "Not saved." : errorMessage(error), actions: [{ label: "Try again", run: () => saves.retry(edit) }] };
    }
    if (edit?.state === "changed") return {
      text: "Not saved · The saved text is different now.",
      actions: [
        ...(edit.showsSaved ? [] : [{ label: "Show saved", run: () => saves.showSaved(edit) }]),
        { label: "Save mine", run: () => saves.saveMine(edit) }
      ]
    };
    if (edit?.state === "gone") return { text: "Not saved · This stage was removed.", actions: [] };
    if (note?.kind === "changed") return { text: "Not saved · This changed somewhere else.", actions: [] };
    if (note?.kind === "partGone") return { text: "Not saved · This part was removed.", actions: [] };
    if (note?.kind === "failed") return { text: "Could not save. Regular Staff did not change the stages.", actions: [] };
    if (note?.kind === "unknown") return { text: NO_CLEAR_ANSWER, actions: [] };
    if (note) return { text: errorMessage(note.error), actions: [] };
    return null;
  });
  // The words stay while the line closes.
  let shown = $state.raw<Line | null>(null);
  $effect.pre(() => { if (line) shown = line; });
</script>

<div class="not-saved" class:not-saved--head={head} inert={!line} use:fold={{ open: line !== null, onclosed: () => { shown = null; } }}>
  <div>
    {#if shown}
      <div class="error-line" role="alert" data-not-saved>
        <span class="error-message">{shown.text}</span>
        {#each shown.actions as action (action.label)}<Button variant="ghost" onclick={action.run}>{action.label}</Button>{/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .not-saved { overflow:hidden; }
  .not-saved > div { display:flow-root; }
  .error-line { align-items:center; gap:var(--space-1) var(--space-3); min-height:38px; margin-top:var(--space-2); padding:var(--space-1) var(--space-1) var(--space-1) var(--space-3); font-size:var(--type-row); line-height:1.4; }
  .not-saved--head .error-line { margin:0 0 var(--space-3); }
  .error-message { flex:1; min-width:0; overflow-wrap:anywhere; }
  @media (max-width: 720px) { .error-line { flex-wrap:wrap; border-radius:16px; } .error-message { flex-basis:60%; } }
</style>
