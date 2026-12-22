<script lang="ts">
  import { wholeText } from "../../lib/packages/wholeText";
  import MarkdownBlock from "../MarkdownBlock.svelte";

  let { text }: { text: string } = $props();
  const pieces = $derived(wholeText(text));
</script>

<div class="stage-text">
  {#each pieces as piece, index (index)}{#if piece.formatted}<MarkdownBlock text={piece.source} quiet="" />{:else}<div class="source">{piece.source.replace(/^\s*\n|\s+$/g, "")}</div>{/if}{/each}
</div>

<style>
  .source { margin:var(--space-3) 0; white-space:pre-wrap; overflow-wrap:anywhere; }
  .source:first-child { margin-top:0; }
  .source:last-child { margin-bottom:0; }
</style>
