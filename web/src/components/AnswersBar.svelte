<script lang="ts">
  /** Under an open page with a form that wants answers: it sends them to the agent. */
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { answersIn, answersSent } from "../lib/htmlAnswersKept.svelte";
  import { READ_AGAIN, SeenAnswers } from "../lib/seenAnswers";
  import { sendAnswers } from "../lib/sendAnswers";
  import AnswersText from "./AnswersText.svelte";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";

  let { scope, page, owner, isSent = false, send: sendHere }: {
    scope: string;
    page: string;
    owner: SendOwner;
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
    error = sendHere ? await sendHere(text) : await sendAnswers(owner, text);
    if (!error) answersSent(scope, page, text);
    sending = false;
  }
</script>

<div class="answers" data-answers-bar>
  {#if error}<ErrorLine error={{ message: error }} />{/if}
  <div class="going" role="status">{#if sent}Sent{:else if answers.text}<AnswersText text={answers.text} />{:else}No answers yet{/if}</div>
  <Button variant="primary" data-send-answers disabled={sending || sent || answers.count === 0 || answers.waits} {...seen.press} onclick={(event) => void send(event)}>Send answers</Button>
</div>

<style>
  .answers { flex:none; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--space-2); padding:var(--space-2) var(--space-5); background:var(--surface-2); }
  .answers > :global(:not(.going, .button)) { flex-basis:100%; }
  .going { flex:1; min-width:0; font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
