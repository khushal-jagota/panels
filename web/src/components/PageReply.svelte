<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { linkAnswers } from "../lib/htmlAnswersKept.svelte";
  import { replyAnswers } from "../lib/replyAnswers.svelte";
  import { reviewReplyComposer } from "../lib/review/replyComposer.svelte";
  import ReviewReplyInput from "./ReviewReplyInput.svelte";
  import ReviewSentLine from "./ReviewSentLine.svelte";

  let { owner, conversationId, file }: {
    owner: SendOwner;
    conversationId: string | null;
    file?: {scope: string; page: string};
  } = $props();
  const draft = untrack(() => conversationId ?? JSON.stringify([owner.kind, owner.id]));
  $effect(() => { if (file) { const { scope, page } = file; untrack(() => linkAnswers(scope, page, { conversationId:draft })); } });
  const answers = $derived(replyAnswers(draft));
  const composer = untrack(() => reviewReplyComposer({
    draftKey: "viewer:" + draft, attachmentDraftId:draft,
    owner, legacyConversationId:conversationId ?? undefined, destination:() => conversationId
  }));
  onMount(() => composer.mount());
</script>

<div class="ticket-artifact-footer" data-artifact-bar>
  <div class="ticket-artifact-footer-column">
    <ReviewSentLine {composer} />
    <ReviewReplyInput {answers} textKey={composer.textKey} uploadDestination={composer.uploadDestination}
      bind:text={composer.text} bind:intakeBusy={composer.intakeBusy} attachmentDisabled={!composer.attachmentReady}
      sendDisabled={!composer.ready} sending={composer.sending} note={composer.returnedNote ?? composer.heldNote}
      onSend={() => composer.send(0, undefined, answers)} onError={problem => composer.error = problem} />
    {#if composer.error}<p role="alert">{String(composer.error)}</p>{/if}
  </div>
</div>
