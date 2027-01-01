<script lang="ts">
  import type { Snippet } from "svelte";
  import PackageText from "../../packages/PackageText.svelte";

  /* A text of the memory that is not in use: one that waits, or an older version. */
  let { note, text, facts, shorter = [], reworded = [], leftOut = [], questionsLeftOut = [], questions, action }: { note: string; text: string; facts?: string; shorter?: readonly { readonly rule: string; readonly lines: readonly string[] }[]; reworded?: readonly string[]; leftOut?: readonly string[]; questionsLeftOut?: readonly string[]; questions: readonly string[]; action?: Snippet } = $props();
</script>

<div class="learned" data-learned-text>
  <div class="learned-head"><p>{note}</p>{@render action?.()}</div>
  {#if text}<PackageText {text} />{/if}
  {#if facts}<PackageText text={facts} />{/if}
  {#if questions.length}<ol>{#each questions as question (question)}<li>{question}</li>{/each}</ol>{/if}
  {#if shorter.length}
    <div class="learned-lines">
      <p>{shorter.length === 1 ? "This rule of today is shorter now. Its old words stand below it. Check that nothing is missing:" : `These ${shorter.length} rules of today are shorter now. The old words stand below each one. Check that nothing is missing:`}</p>
      <ul>{#each shorter as { rule, lines: old }, index (index)}<li><div class="rule"><PackageText text={rule} /></div>{#each old as line, at (at)}<PackageText text={line} />{/each}</li>{/each}</ul>
    </div>
  {/if}
  {@render lines(reworded, reworded.length === 1 ? "The new text says this line of today in its own words. Check that nothing is missing:" : `The new text says these ${reworded.length} lines of today in its own words. Check that nothing is missing:`)}
  {@render lines(leftOut, leftOut.length === 1 ? "This line of the text of today goes away:" : `These ${leftOut.length} lines of the text of today go away:`)}
  {@render lines(questionsLeftOut, questionsLeftOut.length === 1 ? "This question of today goes away:" : `These ${questionsLeftOut.length} questions of today go away:`)}
</div>

{#snippet lines(list: readonly string[], title: string)}
  {#if list.length}<div class="learned-lines"><p>{title}</p><ul>{#each list as line, index (index)}<li><PackageText text={line} /></li>{/each}</ul></div>{/if}
{/snippet}

<style>
  .learned { display:grid; gap:var(--space-3); margin-top:var(--space-2); padding:var(--space-4) var(--page-card-pad); border:var(--border-hairline) solid var(--border-color); border-radius:var(--page-card-radius); font-size:var(--type-body); }
  .learned :global(.stage-text) { min-height:0; padding:0; }
  .learned-head { display:flex; align-items:flex-start; gap:var(--space-3); }
  .learned-head p { flex:1; margin:0; color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.5; }
  .learned-lines { color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.5; }
  .learned-lines p { margin:0 0 var(--space-1); }
  .learned-lines ul { margin:0; padding-left:var(--space-5); }
  .learned-lines li + li:has(.rule) { margin-top:var(--space-2); }
  .rule { color:var(--tone-primary); }
  ol { margin:0; padding-left:var(--space-5); color:var(--tone-primary); line-height:22px; }
</style>
