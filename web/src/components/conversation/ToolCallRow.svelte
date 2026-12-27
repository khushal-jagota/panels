<script lang="ts">
  /**
   * The thread keeps this row's open state because a finished turn folds its work away, which
   * destroys these rows.
   */
  import { presentToolCall } from "../../lib/conversation/toolCallPresentation";
  import type { ToolCallRow } from "../../lib/conversation/transcript";
  import type { SvelteMap, SvelteSet } from "svelte/reactivity";
  import { DiagnosticExpiredError, DIAGNOSTIC_EXPIRED_MESSAGE } from "../../lib/conversation/diagnosticExpiry";
  import { readToolCallDetail } from "../../lib/conversation/wire";
  import ConversationItem from "./items/ConversationItem.svelte";
  import { toolIcon } from "./items/toolIcon";

  const MARKED_LINES_MAXIMUM = 2_000;
  const PROBLEM_WORD = /\b(?:error|Error|ERROR|FAIL|FAILED|Failed|panic|fatal)\b/;

  let {
    row,
    conversationId,
    activityUncertain = false,
    openRows,
    wholeDetails,
    nested = false
  }: {
    row: ToolCallRow;
    conversationId: string;
    activityUncertain?: boolean;
    openRows: SvelteSet<string>;
    wholeDetails: SvelteMap<string, string>;
    nested?: boolean;
  } = $props();

  let detailFailed = $state(false);
  let detailExpired = $state(false);
  let selectedDetail = $state<string | null>(null);

  let open = $derived(openRows.has(row.toolCallId));
  let presentation = $derived(presentToolCall(row));
  let shownDetail = $derived(selectedDetail ?? wholeDetails.get(row.toolCallId) ?? presentation.detail);
  let outputLines = $derived((shownDetail ?? "").replace(/\n$/, "").split("\n"));
  let markedLines = $derived(outputLines.length <= MARKED_LINES_MAXIMUM ? outputLines.map(markProblem) : null);
  let hasOutput = $derived(Boolean(shownDetail) || row.cappedDetailSequence !== null);
  let icon = $derived(presentation.subagent ? { icon: "agent" as const, glyph: null } : toolIcon(presentation.glyphKind, presentation.iconPaths));

  function markProblem(line: string): { before: string; word: string; after: string } {
    const found = PROBLEM_WORD.exec(line);
    return found === null
      ? { before: line, word: "", after: "" }
      : { before: line.slice(0, found.index), word: found[0], after: line.slice(found.index + found[0].length) };
  }

  function toggle(): void {
    if (openRows.has(row.toolCallId)) {
      openRows.delete(row.toolCallId);
      return;
    }
    detailFailed = false;
    detailExpired = false;
    openRows.add(row.toolCallId);
  }

  $effect(() => {
    const at = row.cappedDetailSequence;
    const id = row.toolCallId;
    if (!open || at === null || wholeDetails.has(id) || detailFailed) return;
    const controller = new AbortController();
    void readToolCallDetail(conversationId, at, controller.signal).then(whole => {
      if (controller.signal.aborted || whole === null) return;
      selectedDetail = whole;
      if (whole.length * 2 <= 512 * 1024) wholeDetails.set(id, whole);
    }).catch(reason => {
      if (!controller.signal.aborted) { detailFailed = true; detailExpired = reason instanceof DiagnosticExpiredError; }
    });
    return () => { controller.abort(); selectedDetail = null; };
  });
</script>

{#snippet output()}
  {#if presentation.summaryInFull}<pre data-conversation-tool-call-in-full>{presentation.summaryInFull}</pre>{/if}
  {#if hasOutput}
    <pre data-conversation-tool-output>{#if markedLines !== null}{#each markedLines as line, index (index)}{line.before}{#if line.word}<span class="c2-tool-problem">{line.word}</span>{/if}{line.after}{index < markedLines.length - 1 ? "\n" : ""}{/each}{:else}{shownDetail ?? ""}{/if}</pre>
  {:else}
    <pre data-conversation-tool-no-output>{presentation.outcome === "running" ? "No output yet." : "No output."}</pre>
  {/if}
  {#if detailFailed}
    <div class="cv-item-words" data-conversation-tool-detail-failed>{detailExpired ? DIAGNOSTIC_EXPIRED_MESSAGE : "The rest of this output did not load."}</div>
  {/if}
{/snippet}

<ConversationItem
  icon={icon.icon}
  glyph={icon.glyph}
  status={presentation.outcome === "running" ? "running" : "done"}
  turning={!activityUncertain}
  label={presentation.title}
  preview={presentation.summary}
  previewLiteral={presentation.summaryIsLiteral}
  previewTitle={presentation.summaryInFull ?? presentation.summary ?? undefined}
  ended={presentation.ended}
  failed={presentation.outcome === "failed"}
  {open}
  {nested}
  onToggle={toggle}
  details={presentation.subagent && presentation.outcome === "running" && !hasOutput ? undefined : output}
  copyText={hasOutput ? () => shownDetail ?? "" : undefined}
  data-conversation-row="tool_call"
  data-conversation-tool={row.toolCallId}
  data-conversation-tool-status={row.status}
  data-conversation-tool-outcome={presentation.outcome}
  data-conversation-subagent={presentation.subagent ? "" : undefined}
/>

<style>
  .c2-tool-problem { color: var(--cv-failure-ink); }
</style>
