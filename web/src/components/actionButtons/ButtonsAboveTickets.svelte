<script lang="ts">
  /** The buttons that a Manager puts above its list of Tickets. The list always stays in view. */
  import { standsAboveTickets } from "../../lib/actionButtons/place";
  import type { PageDocument } from "../../lib/pageKit";
  import PageBlocks from "../pageKit/PageBlocks.svelte";

  let { document }: { document: PageDocument | null | undefined } = $props();
  const blocks = $derived(document?.blocks.filter(standsAboveTickets) ?? []);
</script>

{#if blocks.length}<section class="above" aria-label="Buttons" data-buttons-above-tickets><PageBlocks {blocks} /></section>{/if}

<style>
  /* The padding holds the shadow of a raised button inside the scroll. */
  .above { max-height:33svh; margin:calc(var(--page-section-gap) - var(--space-2)) calc(-1 * var(--space-2)) calc(-1 * var(--space-2)); padding:var(--space-2); overflow-y:auto; }
</style>
