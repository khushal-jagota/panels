<script lang="ts">
  import type { Snippet } from "svelte";
  import type { MemoryActivity } from "../../../lib/conversation/view/contracts";
  import MemoryPage from "./MemoryPage.svelte";
  import ConversationItem from "./ConversationItem.svelte";

  let { activity, full, original }: { activity: MemoryActivity; full: boolean; original: Snippet } = $props();
</script>

<ConversationItem icon="panels" label={activity.label} preview={activity.preview}
  status={activity.running ? "running" : "done"} data-conversation-message-from="panels">
  {#snippet details()}
    <div class="steps">
      {#each activity.steps as step, index (index)}
        {@const part = "memory-" + index}
        <ConversationItem nested {part} icon={step.label.includes("Look") ? "search" : step.slug || step.label === "Gave it" ? "read" : "edit"}
          label={step.label} preview={step.preview} ended={step.ended} failed={step.failed} status={step.running ? "running" : "done"}>
          {#snippet details()}
            {#if step.slug}
              <MemoryPage slug={step.slug} {part}/>
            {:else if step.label === "Gave it"}
              <div class="remembered">
                {#each step.lines as line}<p>{line}</p>{/each}
              </div>
          {:else}
            <div class="words">
                <p>{step.lines[0] ?? step.preview}</p>
                {#if step.lines.length > 1}
                    <ul>{#each step.lines.slice(1) as line}<li>{line}</li>{/each}</ul>
                  {/if}
              </div>
            {/if}
          {/snippet}
        </ConversationItem>
      {/each}
      {#if full}
        <ConversationItem nested part="memory-original" icon="read" label="Whole text" details={original} />
      {/if}
    </div>
  {/snippet}
</ConversationItem>

<style>
  .steps { padding: 0 16px 8px 24px; }
  .steps :global(.cv-item.is-nested) { margin: 0 0 2px; }
  .steps :global(.cv-item.is-nested > .cv-item-row) { height: 32px; padding: 0 8px; }
  .steps :global(.cv-item-preview) { flex: 0 1 auto; max-width: none; }
  .remembered { margin: 2px 16px 0 32px; color: var(--cv-t2); font: 13px/20px var(--cv-font); overflow-wrap: anywhere; }
  .remembered p { padding: 8px 0; }
  .remembered p + p { border-top: 1px solid var(--cv-line); }
  .words { margin: 2px 12px 8px 32px; overflow-wrap: anywhere; color: var(--cv-t2); font: 14px/21px var(--cv-font); }
  p, li { white-space: pre-wrap; }
  .steps :global(.cv-item.is-nested:has(.page)) { background: none; }
  p, ul { margin: 0; }
  ul { padding-left: 18px; }
  li + li { margin-top: 6px; }
  @media(max-width:560px) {
    .steps { padding: 0 4px 8px 8px; }
    .words, .remembered { margin-left: 16px; }
  }
</style>
