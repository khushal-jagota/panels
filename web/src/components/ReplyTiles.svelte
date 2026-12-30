<script lang="ts">
  import type { ReplyAnswers } from "../lib/replyAnswers.svelte";
  import { answersSent } from "../lib/htmlAnswersKept.svelte";
  import AnswersTile from "./AnswersTile.svelte";

  let { answers }: { answers: ReplyAnswers } = $props();
  function reveal(hint: HTMLElement): void {
    requestAnimationFrame(() => hint.closest(".review-reply, [data-composer]")?.scrollIntoView({ block: "nearest" }));
  }
</script>

{#each answers.tiles as tile}
  <div class="reply-tile">
    {#if tile.dismiss}
      <span role="status" use:reveal>Check answers, then press ↑ to send.</span>
    {/if}
    <AnswersTile going={tile.going} />
    <button class="chat-att-x" type="button" aria-label="Remove answers" title="Remove answers"
      onclick={() => tile.dismiss ? tile.dismiss() : answersSent(tile.scope, tile.page, tile.text)}>×</button>
  </div>
{/each}

<style>
  .reply-tile [role=status] { position:absolute; left:86px; width:110px; top:50%; transform:translateY(-50%); white-space:normal; color:var(--tone-secondary); font-size:var(--type-small); line-height:1.35; }
  .reply-tile:has([role=status]) { margin-right:122px; }
  .reply-tile { position:relative; flex:none; }
  .reply-tile .chat-att-x { top:3px; right:3px; font-size:14px; }
</style>
