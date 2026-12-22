<script lang="ts">
  import type { KeptWorkView } from "../../../../server/machines/contracts";
  import { linkLabels } from "../../lib/markdownLinks";

  /* The work that only one machine has, each with its place there. */
  let { kept, count }: { kept: readonly KeptWorkView[]; count: number } = $props();
</script>

<ul class="kept-work" data-kept-work>
  {#each kept as item (item.path + item.reason)}
    <li><strong>{linkLabels(item.title)}</strong>: {item.reason}<code>{item.path}</code></li>
  {/each}
  {#if count > kept.length}<li>And {count - kept.length} more.</li>{/if}
</ul>

<style>
  .kept-work { display:grid; gap:var(--space-2); margin:0; padding-left:var(--space-4); font-size:var(--type-small); line-height:1.45; color:var(--tone-secondary); }
  .kept-work strong { color:var(--tone-primary); font-weight:500; }
  .kept-work code { display:block; font:var(--type-code)/1.5 var(--font-mono); color:var(--tone-tertiary); overflow-wrap:anywhere; }
</style>
