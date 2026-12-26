<script lang="ts">
  /** The words that go to the agent from a page. */
  import { visible } from "../lib/conversation/connectionCard";

  let { text }: { text: string } = $props();
  let words = $state<HTMLElement>();
  let height = $state(0);
  let isLong = $state(false);
  let hasMore = $state(false);
  function look(): void {
    if (!words) return;
    isLong = words.scrollHeight > words.clientHeight + 1;
    hasMore = words.scrollHeight - words.scrollTop - words.clientHeight > 1;
  }
  $effect(() => { void [text, height]; look(); });
</script>

<div class="answers-text" data-answers-text>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="words" class:more={hasMore} bind:this={words} bind:clientHeight={height} onscroll={look}
    role="group" aria-label="Your answers" tabindex={isLong ? 0 : undefined}>{visible(text)}</div>
  {#if isLong}<div data-answers-more>Scroll to see all</div>{/if}
</div>

<style>
  .answers-text { min-width:0; font-size:var(--type-small); line-height:18px; color:var(--tone-tertiary); }
  .words { max-height:108px; overflow-y:auto; white-space:pre-wrap; overflow-wrap:anywhere; }
  .words.more { mask-image:linear-gradient(#000 calc(100% - 30px), transparent); }
</style>
