<script lang="ts">
  import type { Snippet } from "svelte";

  // The title carries no status mark: the conversation dock shows working and unread.
  let { title, avatar, line, children }: {
    title: Snippet;
    avatar?: Snippet;
    line: Snippet;
    children?: Snippet;
  } = $props();
</script>

<header class="manager-workspace-head">
  {@render line()}
  {#if avatar}
    <div class="manager-workspace-title-row">
      {@render avatar()}
      <h1 class="manager-workspace-title" data-page-title>{@render title()}</h1>
    </div>
  {:else}
    <h1 class="manager-workspace-title" data-page-title>
      {@render title()}
    </h1>
  {/if}
  {@render children?.()}
</header>

<style>
  .manager-workspace-head { padding-top:0; }
  @media (min-width:721px) { .manager-workspace-head { min-height:var(--page-head-height); } }
  .manager-workspace-title { font-family:var(--font-ui); font-size:var(--type-page-title); font-weight:var(--weight-page-title); line-height:1.25; letter-spacing:-0.02em; margin-top:var(--space-1); overflow-wrap:anywhere; }
  /* Padding on the clamped block would make ClampedText measure an empty recap as overflowing. */
  .manager-workspace-head :global(.manager-workspace-recap) { font-family:var(--font-ui); font-size:var(--type-md); font-weight:500; line-height:24px; max-width:var(--page-prose-measure); color:var(--text-muted); }
</style>
