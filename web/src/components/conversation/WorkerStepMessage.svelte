<script lang="ts">
  import ConversationItem from "./items/ConversationItem.svelte";
  import StepDecisionItem from "./items/StepDecisionItem.svelte";
  import MessageWords from "./items/MessageWords.svelte";
  import type { ViewWorkerStepOpener } from "../../lib/conversation/view/contracts";
  import type { ConversationLens } from "../../lib/conversation/lens";
  import type { MessagePiece } from "../../lib/conversation/wire";
  import { workerRestart } from "../../lib/workerRestart.svelte";

  type StepOutcome = { kind: "refused"; reason: string; detail: string | null } | { kind: "uncertain" };
  let { opener, lens, conversationId, outcome = null }: { opener: ViewWorkerStepOpener; lens: ConversationLens; conversationId: string; outcome?: StepOutcome | null } = $props();
  const decisions = $derived(lens !== "full" && outcome === null ? opener.decisions.filter(decision => decision.in_focus) : opener.decisions);
  const restart = workerRestart();
  const failure = $derived(outcome?.kind === "refused"
    ? { reason: outcome.reason.charAt(0).toUpperCase() + outcome.reason.slice(1), detail: outcome.detail }
    : null);
  const brief = $derived(opener.brief.trim());
  const preview = $derived(brief.split("\n", 1)[0] ?? "");
  const briefPieces = $derived<MessagePiece[]>([
    ...(brief ? [{ piece: "text" as const, text: brief }] : []),
    ...opener.brief_attachments.map(piece => piece.piece === "image" ? { ...piece, file_name: piece.file_name ?? undefined } : piece),
  ]);
</script>

{#snippet briefWords()}<MessageWords content={briefPieces} {conversationId} />{/snippet}

{#snippet failureWords()}
  <div class="cv-item-words">{failure?.reason}</div>
  {#if failure?.detail && failure.detail !== failure.reason}<pre>{failure.detail}</pre>{/if}
  {#if restart?.needed()}
    <div class="cv-item-next"><button type="button" class="cv-button cv-button--secondary cv-button--small" title="Restart and send this again" disabled={restart.busy}
      data-conversation-step-retry="" onclick={() => void restart.restart()}>{restart.busy ? "Sending…" : "Try again"}</button></div>
  {/if}
{/snippet}

<article class="chat-system" data-conversation-row="prompt" data-conversation-worker-step="">
  {#each decisions as decision, index (index)}<StepDecisionItem {decision} part={`decision:${index}`} {conversationId} />{/each}
  {#if (lens === "full" || (outcome && decisions.length === 0)) && briefPieces.length}
    <ConversationItem icon="panels" label="Task brief" {preview} part="brief"
      details={briefWords} copyText={() => brief} data-conversation-worker-brief="" />
  {/if}
  {#if failure}
    <ConversationItem icon="info" failed label="Not delivered" preview={failure.reason} part="failure" details={failureWords}
      copyText={() => failure.detail ?? `Not delivered: ${failure.reason}`} data-conversation-message-status="error" />
  {/if}
</article>
