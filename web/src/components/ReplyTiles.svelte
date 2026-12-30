<script lang="ts">
  import type { ReplyAnswers } from "../lib/replyAnswers.svelte";
  import { answersSent } from "../lib/htmlAnswersKept.svelte";
  import AnswersTile from "./AnswersTile.svelte";

  let { answers }: { answers: ReplyAnswers } = $props();
  function reveal(hint: HTMLElement): void {
    // The composer grows when it adds the tile. Scrolling to its starting
    // height leaves the send button below the edge of a long Review card.
    requestAnimationFrame(function showReply() {
      if (!hint.isConnected) return;
      if (hint.closest(".chat-box[data-moving]")) {
        requestAnimationFrame(showReply);
        return;
      }
      const reply = hint.closest(".review-reply") ?? hint.closest("[data-composer]");
      reply?.scrollIntoView({ block: "nearest" });
    });
  }
</script>

{#each answers.tiles as tile}
  <div class="reply-tile">
    {#if tile.dismiss}
      <span role="status" use:reveal>{tile.closed ? "Check answers, then press ↑ to send." : "Press ↑ to send."}</span>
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
