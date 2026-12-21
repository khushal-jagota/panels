<script lang="ts">
  /** The prompt that opens or resumes a Ticket's Worker step. Each decision it carries is its
   *  own item, and the Worker brief after them is one folded item, "Worker brief", that opens
   *  to its words. Focus shows the decisions the server marks for it, and no brief; Full shows
   *  every decision and the brief. A step that did not reach the Worker shows every decision,
   *  or its brief when it has none, and the thread's "Not delivered" line under them. Its Try
   *  again restarts the Worker. */
  import ConversationItem from "./items/ConversationItem.svelte";
  import StepDecisionItem from "./items/StepDecisionItem.svelte";
  import MessageWords from "./items/MessageWords.svelte";
  import type { ViewWorkerStepOpener } from "../../lib/conversation/view/contracts";
  import type { ConversationLens } from "../../lib/conversation/lens";
  import type { MessagePiece } from "../../lib/conversation/wire";
  import UndeliveredLine from "./UndeliveredLine.svelte";
  import { workerRestart } from "../../lib/workerRestart.svelte";

  /** What became of a step that did not reach the Worker, or null when it arrived. */
  type StepOutcome = { kind: "refused"; reason: string; detail: string | null } | { kind: "uncertain" };
  let { opener, lens, conversationId, outcome = null }: { opener: ViewWorkerStepOpener; lens: ConversationLens; conversationId: string; outcome?: StepOutcome | null } = $props();
  let open = $state(false);
  const decisions = $derived(lens !== "full" && outcome === null ? opener.decisions.filter(decision => decision.in_focus) : opener.decisions);
  const restart = workerRestart();
  const failure = $derived(outcome === null ? null : outcome.kind === "refused"
    ? { outcome: "Not delivered", reason: outcome.reason, detail: outcome.detail }
    : { outcome: "Not confirmed", reason: "the connection dropped while it was sent", detail: null });
  async function copyError(): Promise<void> {
    if (!failure) return;
    try { await navigator.clipboard.writeText(failure.detail ?? `${failure.outcome}: ${failure.reason}`); } catch { /* Nothing to fall back to. */ }
  }
  const brief = $derived(opener.brief.trim());
  const preview = $derived(brief.split("\n", 1)[0] ?? "");
  const briefPieces = $derived<MessagePiece[]>([
    ...(brief ? [{ piece: "text" as const, text: brief }] : []),
    ...opener.brief_attachments.map(piece => piece.piece === "image" ? { ...piece, file_name: piece.file_name ?? undefined } : piece),
  ]);
</script>

{#snippet briefWords()}<MessageWords content={briefPieces} {conversationId} />{/snippet}

<article class="chat-system" data-conversation-row="prompt" data-conversation-worker-step="">
  {#each decisions as decision, index (index)}<StepDecisionItem {decision} {conversationId} />{/each}
  <!-- A step with no decision to show, such as one recorded before decisions were kept, shows its brief so its line has context. -->
  {#if (lens === "full" || (failure && decisions.length === 0)) && briefPieces.length}
    <ConversationItem icon="panels" label="Worker brief" {preview} {open} onToggle={() => (open = !open)}
      details={briefWords} copyText={() => brief} data-conversation-worker-brief="" />
  {/if}
  {#if failure}
    <UndeliveredLine align="start" outcome={failure.outcome} reason={failure.reason} detail={failure.detail} busy={restart?.busy ?? false}
      primary={restart?.needed() ? { label: "Try again", busyLabel: "Sending…", title: "Restart the Worker and send this again", run: () => void restart.restart(), attributes: { "data-conversation-step-retry": "" } } : null}
      menuActions={[{ label: "Copy error", onSelect: copyError, attributes: { "data-conversation-status-copy-error": "" } }]} />
  {/if}
</article>
