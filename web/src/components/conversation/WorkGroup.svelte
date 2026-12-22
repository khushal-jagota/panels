<script lang="ts">
  import ToolCallRow from "./ToolCallRow.svelte";
  import ToolRunSummary from "./ToolRunSummary.svelte";
  import { summarizeToolRun } from "../../lib/conversation/toolCallPresentation";
  import type { ToolCallRow as ToolCallRowType } from "../../lib/conversation/transcript";
  import type { SvelteMap, SvelteSet } from "svelte/reactivity";

  let {
    entries,
    conversationId,
    hidden = false,
    activityUncertain = false,
    openRows,
    wholeDetails
  }: {
    entries: readonly ToolCallRowType[];
    conversationId: string;
    hidden?: boolean;
    activityUncertain?: boolean;
    openRows: SvelteSet<string>;
    wholeDetails: SvelteMap<string, string>;
  } = $props();

  let expanded = $state(false);
  let summary = $derived(summarizeToolRun(entries));
</script>

{#if !hidden && entries.length > 0}
  <div class="c2-run" data-conversation-work-group data-conversation-work-expanded={expanded ? "true" : "false"}>
    {#if entries.length > 1}
      <ToolRunSummary {summary} open={expanded} {activityUncertain} onToggle={() => (expanded = !expanded)}>
        {#snippet steps()}
          {#each entries as entry (entry.key)}
            <ToolCallRow row={entry} {conversationId} {openRows} {wholeDetails} {activityUncertain} nested />
          {/each}
        {/snippet}
      </ToolRunSummary>
    {:else}
      <ToolCallRow row={entries[0]!} {conversationId} {openRows} {wholeDetails} {activityUncertain} />
    {/if}
  </div>
{/if}

<style>
  .c2-run { display: flex; flex-direction: column; min-width: 0; max-width: 100%; }
</style>
