<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ToolRunSummary } from "../../lib/conversation/toolCallPresentation";
  import ConversationItem from "./items/ConversationItem.svelte";
  import { toolIcon } from "./items/toolIcon";

  let {
    summary,
    open = false,
    activityUncertain = false,
    onToggle,
    steps
  }: {
    summary: ToolRunSummary;
    open?: boolean;
    activityUncertain?: boolean;
    onToggle: () => void;
    steps: Snippet;
  } = $props();

  let live = $derived(summary.running !== null);
  let icon = $derived(toolIcon(summary.glyphKind, summary.iconPaths));
</script>

{#snippet nest()}
  <div class="c2-run-steps" data-conversation-work-entries>{@render steps()}</div>
{/snippet}

<ConversationItem
  icon={icon.icon}
  glyph={icon.glyph}
  status={live ? "running" : "done"}
  turning={!activityUncertain}
  label={live && summary.running ? summary.running.title : summary.sentence}
  preview={live && summary.running ? summary.running.summary : null}
  previewLiteral={live && summary.running ? summary.running.summaryIsLiteral : false}
  ended={summary.failedCount > 0 ? `${summary.failedCount} failed` : null}
  failed={summary.failedCount > 0}
  {open}
  {onToggle}
  details={nest}
  data-conversation-work-summary=""
  data-conversation-work-failed={summary.failedCount > 0 ? "true" : undefined}
/>

<style>
  .c2-run-steps { display: flex; flex-direction: column; padding: var(--cv-s1) 0 var(--cv-s1) var(--cv-s5); }
</style>
