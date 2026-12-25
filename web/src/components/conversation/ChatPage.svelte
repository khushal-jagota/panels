<script lang="ts">
  /** Live HTML in a chat message, drawn as in a proposal. Its answers go to the agent as a message. */
  import { getContext, untrack } from "svelte";
  import { answersKind, chatAnswersOwner, type ChatAnswersOwner, type ChatPage } from "../../lib/chatPages/chatPage";
  import type { SendOwner } from "../../lib/conversation/ownerSend";
  import { answersIn, answersSent } from "../../lib/htmlAnswersKept.svelte";
  import { sendAnswers } from "../../lib/sendAnswers";
  import AnswersBar from "../AnswersBar.svelte";
  import LivePage from "../proposalCard/LivePage.svelte";

  let { page, id }: {
    page: ChatPage;
    /** The message and the place of the page in it. */
    id: string;
  } = $props();
  const answersOwner = getContext<ChatAnswersOwner | undefined>(chatAnswersOwner);
  const owner = $derived(answersOwner?.() ?? null);
  const scope = $derived(`chat:${id}`);
  const answers = $derived(answersIn(scope, id));
  const waits = $derived(answers.count > 0 && answers.sent !== answers.text);
  // A file says what it asks only when it is open.
  const kind = $derived(!owner ? null : "html" in page ? answersKind(page.html) : answers.asks ? "form" : null);
  let live = $state<LivePage>();
  let sending = $state(false);
  const answered = $derived(kind === "press" && (sending || answers.sent !== undefined));

  $effect(() => {
    if (kind !== "press" || !waits || !owner) return;
    untrack(() => { if (!sending && live?.pressedJustNow()) void send(owner, answers.text); });
  });
  async function send(to: SendOwner, text: string): Promise<void> {
    sending = true;
    if (!(await sendAnswers(to, text))) answersSent(scope, id, text);
    sending = false;
  }
</script>

<div class="chat-page" data-chat-page data-answers-scope={owner ? scope : undefined}>
  <div inert={answered}><LivePage bind:this={live} {id} address={"address" in page ? page.address : undefined} html={"html" in page ? page.html : undefined} name={page.name} /></div>
  {#if owner && (kind === "form" || (kind === "press" && waits && !sending))}<AnswersBar {scope} page={id} {owner} />{/if}
</div>

<style>
  .chat-page { width:100%; min-width:0; }
  .chat-page :global(.answers) { padding:0 0 var(--space-2); background:none; }
</style>
