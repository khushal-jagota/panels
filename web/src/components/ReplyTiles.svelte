<script lang="ts">
  import type { ReplyAnswers } from "../lib/replyAnswers.svelte";
  import { answersSent } from "../lib/htmlAnswersKept.svelte";
  import AnswersTile from "./AnswersTile.svelte";

  let { answers }: { answers: ReplyAnswers } = $props();
</script>

{#each answers.tiles as tile}
  <div class="reply-tile">
    <AnswersTile going={tile.going} />
    <button class="chat-att-x" type="button" aria-label="Remove answers" title="Remove answers"
      onclick={() => answersSent(tile.scope, tile.page, tile.text)}>×</button>
  </div>
{/each}

<style>
  .reply-tile { position:relative; flex:none; }
  .reply-tile .chat-att-x { top:3px; right:3px; font-size:14px; }
</style>
