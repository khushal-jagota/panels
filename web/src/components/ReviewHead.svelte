<script lang="ts">
  import type { Snippet } from "svelte";
  import ClampedText from "./ClampedText.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";

  let { recap, part, title }: {
    recap: string;
    /** The part that the owner reads. Only an act of the owner changes it. */
    part?: string;
    title: Snippet;
  } = $props();

  // A recap that changes in the background can take another line, which moves the buttons below it.
  let held: { part?: string; recap: string } | null = null;
  const shown = $derived.by(() => {
    if (!held || part !== undefined && held.part !== part) held = { part, recap };
    return held.recap;
  });
</script>

<div class="review-page-head">
  {@render title()}
  {#if shown.trim()}<ClampedText class="review-recap" contentKey={shown} data-review-recap><MarkdownBlock text={shown} /></ClampedText>{/if}
</div>
