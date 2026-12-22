<script lang="ts">
  /** A message between this agent and another one, as one item: "Message received · from
   *  <name>" or "Message sent · to <name>". The body includes any delivery failure. */
  import type { ConversationLens } from "../../../lib/conversation/lens";
  import ConversationItem from "./ConversationItem.svelte";
  import MessagePieces from "../MessagePieces.svelte";
  import { principalName } from "./principalName.svelte";
  import { messageContentText, type MessagePiece, type SentMessagePiece } from "../../../lib/conversation/wire";
  import type { ViewPrincipal } from "../../../lib/conversation/view/contracts";

  let { lens, direction, principal, senderLabel = "", content, conversationId, failure = null, outcome = null, ...attributes }: {
    lens: ConversationLens;
    direction: "received" | "sent";
    /** The other agent: who sent it, or who it went to. */
    principal: ViewPrincipal | null | undefined;
    /** The label Panels wrote on the message, which names the other agent until its title is read. */
    senderLabel?: string;
    content: readonly (MessagePiece | SentMessagePiece)[];
    conversationId: string;
    /** Why it was not delivered, in plain words, or null. */
    failure?: string | null;
    /** What became of a received message that did not reach this agent ("Not delivered"), or null. */
    outcome?: string | null;
    [attribute: `data-${string}`]: string | undefined;
  } = $props();

  let open = $state(false);
  const name = principalName(() => principal, () => senderLabel);
</script>

{#snippet body()}
  <MessagePieces {content} {conversationId} />
  {#if failure}<p class="cv-agent-message-failure" data-conversation-message-failure>{failure}</p>{/if}
{/snippet}

{#snippet details()}
  <div class="cv-item-words">{@render body()}</div>
{/snippet}

<ConversationItem icon="message" label={direction === "sent" ? "Message sent" : outcome ? "Message" : "Message received"}
  preview={`${direction === "received" ? "from" : "to"} ${name.current}`}
  ended={direction === "sent" ? (failure ? "Failed" : null) : outcome}
  note={lens === "full" ? null : body} details={lens === "full" ? details : undefined}
  {open} onToggle={() => (open = !open)}
  copyText={() => messageContentText(content)} {...attributes} />

<style>
  .cv-agent-message-failure { margin: var(--cv-s2) 0 0; color: var(--cv-system-ink); }
</style>
