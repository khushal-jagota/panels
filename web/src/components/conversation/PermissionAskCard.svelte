<script lang="ts">
  import { USER_ANSWER, USER_PERMISSION } from "../../../../server/tickets/logic/status_presentation";
  import { command_note } from "../../../../server/shared/commandNote";
  import LinkedText from "../LinkedText.svelte";
  import type { Snippet } from "svelte";
  import AskShell from "./AskShell.svelte";
  import AskOptionContent from "./AskOptionContent.svelte";
  import {
    askChoiceForDigit,
    askQuestionChoices,
    askShape,
    permissionAnswerRows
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
    docked = false,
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
    docked?: boolean;
    onAnswer: (optionId: string) => void;
  } = $props();

  let shape = $derived(askShape(ask));
  let rows = $derived(shape === "question"
    ? askQuestionChoices(ask).map((choice) => ({ ...choice, emphasis: "option" as const }))
    : permissionAnswerRows(ask));
  let detail = $derived(readableConversationDetail(ask.detail));
  let commandNote = $derived(shape === "question" ? null : command_note(ask.detail));
  /** Only a word that a line could break inside needs a span that holds it together. */
  let detailPieces = $derived.by(() => {
    const pieces: { text: string; held: boolean }[] = [];
    for (const text of detail?.split(/([ \n]+)/) ?? []) {
      const held = !/^(?:[ \n]*|\w{1,24})$/.test(text), last = pieces.at(-1);
      if (last && !held && !last.held) last.text += text;
      else if (text) pieces.push({ text, held });
    }
    return pieces;
  });
  let tiles = $derived(rows);
  let eyebrow = $derived(shape === "question" ? USER_ANSWER : USER_PERMISSION);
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
    const byDigit = shape === "question"
      ? askChoiceForDigit(ask, digit)
      : rows.find((row) => row.shortcutDigit === digit) ?? null;
    if (byDigit === null) return;
    event.preventDefault();
    pick(byDigit.optionId);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<AskShell
  kind={shape === "question" ? "question" : "permission"}
  {eyebrow}
  title={ask.title}
  {framed}
  {replyStrip}
  {onStop}
  stopDisabled={busy}
  aria-label={shape === "question" ? "Question" : "Permission ask"}
  data-conversation-ask={ask.askId}
  data-conversation-ask-shape={shape}
>
  {#if commandNote}
    <p class="c2-ask-from-app" data-conversation-ask-from-app><strong>Regular Staff:</strong> {commandNote}</p>
  {/if}
  {#if shape !== "question" && detail}
    <pre class="c2-ask-detail" data-conversation-ask-detail>{#each detailPieces as piece, index (index)}{#if piece.held}<span class="c2-ask-word">{piece.text}</span>{:else}{piece.text}{/if}{/each}</pre>
  {/if}
  {#if shape !== "question" && ask.reason}
    <p class="c2-ask-note" data-conversation-ask-reason><LinkedText text={ask.reason} /></p>
  {/if}
  <div class="cv-ask-rows c2-ask-choices" class:after-detail={shape !== "question" && detail} role="group" aria-label="Answers">
    {#each tiles as row, index (row.optionId)}
      <button
        type="button"
        class="cv-ask-row c2-ask-choice"
        data-conversation-ask-choice={row.optionId}
        data-conversation-ask-action={shape === "question" ? undefined : row.optionId}
        data-conversation-ask-emphasis={shape === "question" ? undefined : row.emphasis}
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

  {#if shape === "shapeless"}
    <p class="c2-ask-note" data-conversation-ask-fallback>
      No answers are available. Stop the turn to cancel the request.
    </p>
  {/if}
  {#if note}
    <p class="c2-ask-note" data-conversation-ask-note>{note}</p>
  {/if}
</AskShell>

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
  .c2-ask-from-app {
    margin: 0 0 var(--cv-s3);
    color: var(--cv-t1);
    font: var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
  }
  .c2-ask-word { white-space: pre; }
  .c2-ask-raw-toggle { margin: var(--cv-s2) 0 0 calc(var(--cv-s2) * -1); }
  .c2-ask-raw-toggle + .c2-ask-detail { margin-block-start: var(--cv-s2); }
  .c2-ask-choices.after-detail { margin-block-start: var(--cv-s4); }
  .c2-ask-choice[data-conversation-ask-emphasis="decline"] :global(.cv-ask-label) { color: var(--cv-failure-ink); }
  .c2-ask-choice[data-conversation-ask-emphasis="primary"] :global(.cv-ask-label) { color: var(--cv-hover-ink); font-weight: var(--cv-weight-label); }
  .c2-ask-note {
    margin: var(--cv-s3) 0 0;
    color: var(--cv-t3);
    font: var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
    overflow-wrap: anywhere;
  }
</style>
