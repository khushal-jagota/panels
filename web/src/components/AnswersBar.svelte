<script lang="ts">
  /** Under an open page with a form that wants answers: it sends them to the agent. */
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { answersIn, answersSent } from "../lib/htmlAnswersKept.svelte";
  import { READ_AGAIN, SeenAnswers } from "../lib/seenAnswers";
  import { sendAnswers, type AnsweredMessage } from "../lib/sendAnswers";
  import AnswersTile from "./AnswersTile.svelte";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";

  let { scope, page, owner, message, isSent = false, send: sendHere }: {
    scope: string;
    page: string;
    owner: SendOwner;
    /** The message that the answers end. */
    message?: AnsweredMessage;
    /** The page has its one answer. */
    isSent?: boolean;
    send?: (text: string) => Promise<string | null>;
  } = $props();
  const answers = $derived(answersIn(scope, page));
  const sent = $derived(isSent || answers.count > 0 && answers.sent === answers.text);
  let sending = $state(false);
  let error = $state<string | null>(null);

  const seen = new SeenAnswers(() => answers.text);

  async function send(event: MouseEvent): Promise<void> {
    const { text } = answers;
    if (seen.take(event) !== text) { error = READ_AGAIN.message; return; }
    sending = true;
    error = sendHere ? await sendHere(text) : await sendAnswers(owner, text, message);
    if (!error) answersSent(scope, page, text);
    sending = false;
  }
</script>

<div class="answers" data-answers-bar>
  {#if error}<ErrorLine error={{ message: error }} />{/if}
  <div role="status">{#if sent}<span class="sent"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7" /></svg>Sent</span>{:else if answers.text}<AnswersTile going={answers.going} />{/if}</div>
  {#if !sent}<Button variant="primary" data-send-answers disabled={sending || answers.count === 0 || answers.waits} {...seen.press} onclick={(event) => void send(event)}>Send answers</Button>{/if}
</div>

<style>
  .answers { flex:none; display:flex; flex-wrap:wrap; align-items:flex-end; gap:var(--space-2); padding:var(--space-2) var(--space-5); background:var(--surface-2); }
  .answers > :global(:not(.button, [role="status"])) { width:100%; }
  [role="status"]:empty { display:none; }
  .sent svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
  .sent { display:inline-flex; align-items:center; gap:6px; font-size:var(--type-small); line-height:18px; color:var(--accent-done); }
  @media (pointer:coarse) { .answers > :global(.button) { height:var(--button-main-height); padding-inline:16px; } }
</style>
