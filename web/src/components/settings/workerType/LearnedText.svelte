<script lang="ts">
  import type { Snippet } from "svelte";
  import PackageText from "../../packages/PackageText.svelte";

  /* A text of the memory that is not in use: one that waits, or an older version. */
  let { note, text, facts, leftOut = [], questions, action }: { note: string; text: string; facts?: string; leftOut?: readonly string[]; questions: readonly string[]; action?: Snippet } = $props();
</script>

<div class="learned" data-learned-text>
  <div class="learned-head"><p>{note}</p>{@render action?.()}</div>
  {#if text}<PackageText {text} />{/if}
  {#if facts}<PackageText text={facts} />{/if}
  {#if questions.length}<ol>{#each questions as question (question)}<li>{question}</li>{/each}</ol>{/if}
  {#if leftOut.length}
    <div class="learned-left-out" data-left-out><p>{leftOut.length === 1 ? "This line of the text of today goes away:" : `These ${leftOut.length} lines of the text of today go away:`}</p><ul>{#each leftOut as line, index (index)}<li>{line}</li>{/each}</ul></div>
  {/if}
</div>

<style>
  .learned { display:grid; gap:var(--space-3); margin-top:var(--space-2); padding:var(--space-4) var(--page-card-pad); border:var(--border-hairline) solid var(--border-color); border-radius:var(--page-card-radius); font-size:var(--type-body); }
  .learned :global(.stage-text) { min-height:0; padding:0; }
  .learned-head { display:flex; align-items:flex-start; gap:var(--space-3); }
  .learned-head p { flex:1; margin:0; color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.5; }
  .learned-left-out { color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.5; }
  .learned-left-out p { margin:0 0 var(--space-1); }
  .learned-left-out ul { margin:0; padding-left:var(--space-5); }
  .learned-left-out li { white-space:pre-wrap; }
  ol { margin:0; padding-left:var(--space-5); color:var(--tone-primary); line-height:22px; }
</style>
