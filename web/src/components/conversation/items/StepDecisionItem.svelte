<script lang="ts">
  /** A decision on a Ticket proposal, as one item: "Sent back Wireframe · by Khushal" or
   *  "Approved Plan · by Chief". A press opens the note and its files. A decision with no
   *  note is the line alone. */
  import ConversationItem from "./ConversationItem.svelte";
  import MessageWords from "./MessageWords.svelte";
  import { principalName } from "./principalName.svelte";
  import type { ViewStepDecision } from "../../../lib/conversation/view/contracts";
  import type { MessagePiece } from "../../../lib/conversation/wire";

  let { decision, conversationId }: { decision: ViewStepDecision; conversationId: string } = $props();
  let open = $state(false);
  const name = principalName(() => decision.decided_by, () => decision.decided_by_label);
  const said = $derived<MessagePiece[]>([
    ...(decision.note ? [{ piece: "text" as const, text: decision.note }] : []),
    ...decision.attachments.map(piece => piece.piece === "image" ? { ...piece, file_name: piece.file_name ?? undefined } : piece),
  ]);
</script>

{#snippet note()}<MessageWords content={said} {conversationId} />{/snippet}

<div class="cv-step-decision" data-conversation-step-decision={decision.decision}>
  <ConversationItem icon={decision.decision === "approve" ? "check" : "send-back"}
    label={`${decision.decision === "approve" ? "Approved" : "Sent back"} ${decision.field_label}`}
    preview={`by ${name.current}`} {open} onToggle={() => (open = !open)}
    details={said.length ? note : undefined} />
</div>
