<script lang="ts">
  import ConversationItem from "./ConversationItem.svelte";
  import MessageWords from "./MessageWords.svelte";
  import { principalName } from "./principalName.svelte";
  import { messageContentText, type MessagePiece, type SentMessagePiece } from "../../../lib/conversation/wire";
  import type { ViewPrincipal } from "../../../lib/conversation/view/contracts";

  let { direction, principal, senderLabel = "", content, conversationId, failure = null, outcome = null, ...attributes }: {
    direction: "received" | "sent" | "recorded";
    principal: ViewPrincipal | null | undefined;
    senderLabel?: string;
    content: readonly (MessagePiece | SentMessagePiece)[];
    conversationId: string;
    failure?: string | null;
    outcome?: string | null;
    [attribute: `data-${string}`]: string | undefined;
  } = $props();

  const name = principalName(() => principal, () => senderLabel);
</script>

{#snippet details()}
  <MessageWords {content} {conversationId} />
  {#if failure}<p class="cv-item-words cv-agent-message-failure" data-conversation-message-failure>{failure}</p>{/if}
{/snippet}

<ConversationItem icon="message" label={direction === "sent" ? "Message sent" : outcome || direction === "recorded" ? "Message" : "Message received"}
  preview={`${direction === "sent" ? "to" : "from"} ${name.current}`}
  ended={direction === "sent" ? (failure ? "Failed" : null) : outcome} failed={failure !== null && outcome !== "Discarded"}
  {details} copyText={() => messageContentText(content)} {...attributes} />

<style>
  p.cv-agent-message-failure { color: var(--cv-system-ink); }
</style>
