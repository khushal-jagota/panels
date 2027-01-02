<script lang="ts">
  import { fetchJson } from "../../../lib/api";
  import { openedLine } from "../../../lib/conversation/openedRows";
  let { slug, part }: { slug: string; part: string } = $props();
  const line = openedLine(() => part);
  const page = $derived(line.open ? fetchJson<{ text: string }>("/api/memory/current-page?slug=" + encodeURIComponent(slug)) : null);
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scrolling inside the recessed page) -->
<div class="page" role="region" aria-label="Current page" tabindex="0">
  {#await page}Loading…{:then value}{value?.text || "This page is unavailable."}{:catch}This page is unavailable.{/await}
</div>

<style>
  .page { box-sizing: border-box; margin: 2px 8px 6px; padding: 14px 16px; max-height: 300px; overflow: auto; border-radius: 8px; background: var(--surface-recessed); color: var(--cv-t2); font: 14px/21px var(--cv-font); white-space: pre-wrap; overflow-wrap: anywhere; }
  :global([data-theme=light]) .page { background: var(--cv-control); }
</style>
