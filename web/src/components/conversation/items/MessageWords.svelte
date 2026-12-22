<script lang="ts">
  import MessagePieces from "../MessagePieces.svelte";
  import type { MessagePiece, SentMessagePiece } from "../../../lib/conversation/wire";

  let { content, conversationId }: {
    content: readonly (MessagePiece | SentMessagePiece)[];
    conversationId: string;
  } = $props();
</script>

<div class="cv-item-words cv-message-words" data-conversation-message-words>
  <MessagePieces {content} {conversationId} />
</div>

<style>
  .cv-message-words :global(.markdown) {
    font-size: inherit;
    line-height: inherit;
    color: inherit;
  }
  .cv-message-words.cv-message-words :global(.markdown :is(strong, b)) { color: inherit; }
</style>
