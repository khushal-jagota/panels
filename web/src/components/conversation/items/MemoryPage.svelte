<script lang="ts">
  import MarkdownBlock from "../../MarkdownBlock.svelte";
  import { fetchJson } from "../../../lib/api";
  import { openedLine } from "../../../lib/conversation/openedRows";
  let { slug, part }: { slug: string; part: string } = $props();
  const line = openedLine(() => part);
  const page = $derived(line.open ? fetchJson<{ text: string }>("/api/memory/current-page?slug=" + encodeURIComponent(slug)) : null);
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scrolling inside the recessed page) -->
<div class="page" role="region" aria-label="Current page" tabindex="0">
  {#await page}Loading…{:then value}<MarkdownBlock text={value?.text || "This page is unavailable."} message />{:catch}This page is unavailable.{/await}
</div>

<style>
  .page { box-sizing: border-box; margin: 2px 8px 6px; padding: 14px 16px; max-height: 300px; overflow: auto; border-radius: 8px; background: var(--surface-recessed); color: var(--cv-t2); font: 13px/20px var(--cv-font); overflow-wrap: anywhere; }
  .page :global(.markdown) { font: inherit; color: inherit; }
  .page :global(.markdown h3) { margin: 16px 0 6px; font-size: 13px; line-height: 20px; color: var(--cv-t1); }
  .page :global(.markdown ul) { padding-left: 18px; margin: 0; }
  .page :global(.markdown li) { margin-bottom: 6px; }
  .page :global(.markdown > :first-child) { margin-top: 0; }
  :global([data-theme=light]) .page { background: var(--cv-control); }
</style>
