<script lang="ts">
  /** The answers that go to the agent from a page. */
  import { visible } from "../lib/conversation/connectionCard";
  import type { GoingAnswers } from "../lib/htmlAnswers";

  let { going }: { going: GoingAnswers[] } = $props();
  let words = $state<HTMLElement>();
  let height = $state(0);
  let isLong = $state(false);
  let hasMore = $state(false);
  function look(): void {
    if (!words) return;
    isLong = words.scrollHeight > words.clientHeight + 1;
    hasMore = words.scrollHeight - words.scrollTop - words.clientHeight > 1;
  }
  $effect(() => { void [going, height]; look(); });
</script>

<div class="answers-text" data-answers-text>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="words" class:more={hasMore} bind:this={words} bind:clientHeight={height} onscroll={look}
    role="group" aria-label="Your answers" tabindex={isLong ? 0 : undefined}>
    {#each going as { title, answers }}
      {#if title}<div class="title">{visible(title)}</div>{/if}
      <dl>{#each answers as { name, words }}<dt>{visible(name)}</dt><dd>{visible(words)}</dd>{/each}</dl>
    {/each}
  </div>
  {#if isLong}<div data-answers-more>Scroll to see all</div>{/if}
</div>

<style>
  .answers-text { min-width:0; font-size:var(--type-small); line-height:18px; color:var(--tone-tertiary); }
  .words { max-height:108px; overflow-y:auto; overflow-wrap:anywhere; }
  dl { display:grid; grid-template-columns:fit-content(40%) minmax(0,1fr); gap:2px 14px; margin:0; }
  dl:not(:last-child) { margin-bottom:var(--space-2); }
  dd { margin:0; color:var(--tone-primary); white-space:pre-wrap; }
  .words.more { mask-image:linear-gradient(#000 calc(100% - 30px), transparent); }
</style>
