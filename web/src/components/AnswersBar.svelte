<script lang="ts">
  /** Under an open page with a form that wants answers: it sends them to the agent. */
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { answersIn, answersSent } from "../lib/htmlAnswersKept.svelte";
  import { sendAnswers } from "../lib/sendAnswers";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";

  let { scope, page, owner, isSent = false, send: sendHere }: {
    scope: string;
    page: string;
    owner: SendOwner;
    /** The page has its one answer. */
    isSent?: boolean;
    send?: () => Promise<string | null>;
  } = $props();
  const answers = $derived(answersIn(scope, page));
  const sent = $derived(isSent || answers.count > 0 && answers.sent === answers.text);
  let sending = $state(false);
  let error = $state<string | null>(null);

  async function send(): Promise<void> {
    const { text } = answers;
    sending = true;
    error = sendHere ? await sendHere() : await sendAnswers(owner, text);
    if (!error) answersSent(scope, page, text);
    sending = false;
  }
</script>

<div class="answers" data-answers-bar>
  {#if error}<ErrorLine {error} />{/if}
  <span role="status">{sent ? "Sent" : answers.count === 0 ? "No answers yet" : answers.count === 1 ? "1 answer" : `${answers.count} answers`}</span>
  <Button variant="primary" data-send-answers disabled={sending || sent || answers.count === 0} onclick={() => void send()}>Send answers</Button>
</div>

<style>
  .answers { flex:none; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--space-2); padding:var(--space-2) var(--space-5); background:var(--surface-2); }
  .answers > :global(:not(span, .button)) { flex-basis:100%; }
  span { font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
