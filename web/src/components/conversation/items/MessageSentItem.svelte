<script lang="ts">
  import type { ConversationLens } from "../../../lib/conversation/lens";
  import AgentMessageItem from "./AgentMessageItem.svelte";
  import { messageNotDelivered, refusalSentence, type TranscriptRow } from "../../../lib/conversation/transcript";
  import type { PromptDeliveryRefusalReason } from "../../../lib/conversation/wire";

  let { lens, row, conversationId }: {
    lens: ConversationLens;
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

<AgentMessageItem {lens} direction="sent" principal={row.recipient} content={row.content} {conversationId} {failure}
  data-conversation-row="message_to_agent" />
