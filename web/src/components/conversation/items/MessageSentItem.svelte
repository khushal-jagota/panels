<script lang="ts">
  import AgentMessageItem from "./AgentMessageItem.svelte";
  import { messageNotDelivered, refusalSentence, type TranscriptRow } from "../../../lib/conversation/transcript";
  import type { PromptDeliveryRefusalReason } from "../../../lib/conversation/wire";

  let { row, conversationId }: {
    row: Extract<TranscriptRow, { kind: "message_to_agent" }>;
    conversationId: string;
  } = $props();

  const failure = $derived.by(() => {
    const said = row.deliveryFailure?.trim();
    if (!said) return null;
    const isCode = /^[a-z]+(?:_[a-z]+)+$/.test(said);
    return messageNotDelivered(isCode ? refusalSentence(said as PromptDeliveryRefusalReason) : said);
  });
</script>

<AgentMessageItem direction="sent" principal={row.recipient} content={row.content} {conversationId} {failure}
  data-conversation-row="message_to_agent" />
