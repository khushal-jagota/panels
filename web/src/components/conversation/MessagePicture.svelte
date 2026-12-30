<script lang="ts">
  /** A local picture uses the same message, sandbox and reply tiles. It has no destination. */
  import { setContext } from "svelte";
  import { chatAnswersOwner, type ChatAnswersOwner } from "../../lib/chatPages/chatPage";
  import { picturesAskFirst } from "../../lib/markdown/outsidePictures";
  import { replyAnswers } from "../../lib/replyAnswers.svelte";
  import MessagePieces from "./MessagePieces.svelte";
  import ReviewReplyInput from "../ReviewReplyInput.svelte";
  import "../reviewMessage.css";
  import "./focus.css";

  let { text, review }: { text: string; review: boolean } = $props();
  const id = "preview";
  picturesAskFirst(false);
  setContext<ChatAnswersOwner>(chatAnswersOwner, () => ({kind:"manager", id}));
  const answers = $derived(replyAnswers(id));
  let direct = $state("");
</script>

<div data-conversation-pane={review ? undefined : ""} data-conversation-lens={review ? undefined : "focus"}>
<main class:chat-thread={!review} data-message-picture data-answer={direct || answers.text}>
  <div class:review-message-card={review} class:page-card-inset={review}>
    <div class:review-message-run={review} class:chat-a={!review}>
      <MessagePieces content={[{piece:"text", text}]} conversationId={id}
        pages={{sequence:1, places:[0], answered:() => false, preview: value => { direct = value; }}} />
    </div>
    <ReviewReplyInput {answers} textKey={id} uploadDestination={{kind:"manager",id,expected_conversation_id:id}}
      attachmentDisabled onSend={() => {}} onError={() => {}} />
  </div>
</main>
</div>

<style>
  :global(html), :global(body), :global(#app) { height:auto; min-height:0; overflow:visible; }
  main { padding:24px; background:var(--page-ground); font-family:var(--font-ui); }
  main.chat-thread { padding:16px; scrollbar-gutter:auto; overflow:visible; }
</style>
