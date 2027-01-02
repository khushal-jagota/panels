<script lang="ts">
  import { USER_ANSWER } from "../../../../server/tickets/logic/status_presentation";
  import { command_note } from "../../../../server/shared/commandNote";
  import PermissionDetail from "./PermissionDetail.svelte";
  import PermissionCard from "../PermissionCard.svelte";
  import PermissionAnswers from "../PermissionAnswers.svelte";
  import { visible } from "../../lib/conversation/connectionCard";
  import type { Snippet } from "svelte";
  import AskShell from "./AskShell.svelte";
  import AskOptionContent from "./AskOptionContent.svelte";
  import {
    askChoiceForDigit,
    askQuestionChoices,
    askShape
  } from "../../lib/conversation/composer";
  import { readableConversationDetail } from "../../lib/conversation/conversationDetail";
  import type { PermissionAskOption } from "../../lib/conversation/wire";

  let {
    ask,
    busy = false,
    answerAvailable = true,
    note = null,
    framed = true,
    replyStrip,
    onStop,
    review = false,
    onAnswer
  }: {
    ask: {
      askId: string;
      title: string;
      detail: string | null;
      reason?: string | null;
      options: readonly PermissionAskOption[];
    };
    busy?: boolean;
    answerAvailable?: boolean;
    note?: string | null;
    framed?: boolean;
    replyStrip?: Snippet;
    onStop?: () => void;
    review?:boolean;
    docked?: boolean;
    onAnswer: (optionId: string) => void;
  } = $props();

  let shape = $derived(askShape(ask));
  const tiles = $derived(askQuestionChoices(ask));
  const detail = $derived(readableConversationDetail(ask.detail));
  const commandNote = $derived(command_note(ask.detail));
  const choices = $derived(ask.options.map(option => ({
    value:option.option_id, label:option.label,
    kind:option.option_kind === "allow_once" ? "main" as const : option.option_kind === "reject_once" ? "decline" as const : "more" as const
  })));
  let rawOpen = $state(false);

  function pick(optionId: string): void {
    if (busy || !answerAvailable) return;
    onAnswer(optionId);
  }

  function onWindowKeydown(event: KeyboardEvent): void {
    if (busy || !answerAvailable) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    const digit = Number.parseInt(event.key, 10);
    if (shape !== "question") return;
    const byDigit = askChoiceForDigit(ask,digit);
    if (byDigit === null) return;
    event.preventDefault();
    pick(byDigit.optionId);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet request()}
  {#if commandNote}<p data-review-ask-from-app={review || undefined} data-conversation-ask-from-app><strong>Regular Staff:</strong> {commandNote}</p>{/if}
  {#if detail}<PermissionDetail title={ask.title} {detail} {review} />{/if}
{/snippet}
{#snippet stop()}
  {#if onStop}<button type="button" class="button button--secondary" data-conversation-stop data-conversation-ask-stop disabled={busy} onclick={onStop}>Stop turn</button>{/if}
{/snippet}
{#if shape !== "question"}
  <PermissionCard linked title={visible(ask.title)} subtitle={ask.reason && visible(ask.reason)}
    request={detail || commandNote ? request : undefined} aside={onStop ? stop : undefined}
    data-ask-shell data-ask-kind="permission" data-conversation-ask={review ? undefined : ask.askId} data-conversation-ask-shape={shape}>
    {#snippet actions()}
      <PermissionAnswers {choices} {review} disabled={busy || !answerAvailable} onanswer={pick} />
    {/snippet}
    {#if shape === "shapeless"}<p data-conversation-ask-fallback>No answers are available. Stop the turn to cancel the request.</p>{/if}
    {#if note}<p data-conversation-ask-note>{note}</p>{/if}
    {@render replyStrip?.()}
  </PermissionCard>
{:else}
<AskShell
  kind="question"
  eyebrow={USER_ANSWER}
  title={ask.title}
  {framed}
  {replyStrip}
  {onStop}
  stopDisabled={busy}
  aria-label="Question"
  data-conversation-ask={ask.askId}
  data-conversation-ask-shape={shape}
>
  <div class="cv-ask-rows c2-ask-choices" role="group" aria-label="Answers">
    {#each tiles as row, index (row.optionId)}
      <button
        type="button"
        class="cv-ask-row c2-ask-choice"
        data-conversation-ask-choice={row.optionId}
        data-conversation-ask-shortcut={row.shortcutDigit ?? undefined}
        aria-keyshortcuts={row.shortcutDigit === null ? undefined : String(row.shortcutDigit)}
        disabled={busy || !answerAvailable}
        onclick={() => pick(row.optionId)}
      >
        <AskOptionContent label={row.label} digit={row.shortcutDigit} keyTag="kbd" />
      </button>
    {/each}
  </div>
  {#if shape === "question" && detail}
    <button
      type="button"
      class="cv-button cv-button--ghost cv-button--small c2-ask-raw-toggle"
      data-conversation-ask-raw-toggle
      aria-expanded={rawOpen}
      onclick={() => (rawOpen = !rawOpen)}
    >{rawOpen ? "Hide the request" : "Show the request"}</button>
    {#if rawOpen}
      <pre class="c2-ask-detail" data-conversation-ask-detail>{detail}</pre>
    {/if}
  {/if}

  {#if note}
    <p class="c2-ask-note" data-conversation-ask-note>{note}</p>
  {/if}
</AskShell>
{/if}

<style>
  .c2-ask-detail {
    margin: 0;
    max-height: 240px;
    overflow: auto;
    padding: var(--cv-s3) var(--cv-s4);
    border: 1px solid var(--cv-control-edge);
    border-radius: var(--cv-r-lg);
    background: var(--cv-code-surface);
    color: var(--cv-inline-code-ink);
    font: var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-code) var(--cv-mono);
    white-space: pre-wrap;
    overflow-wrap: normal;
  }
  .c2-ask-raw-toggle { margin: var(--cv-s2) 0 0 calc(var(--cv-s2) * -1); }
  .c2-ask-raw-toggle + .c2-ask-detail { margin-block-start: var(--cv-s2); }
  .c2-ask-note {
    margin: var(--cv-s3) 0 0;
    color: var(--cv-t3);
    font: var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
    overflow-wrap: anywhere;
  }
</style>
