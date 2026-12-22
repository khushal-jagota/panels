<script lang="ts">
  /** One part of a proposal, under its label. */
  import type { DrawnPart, ImageValue } from "../../lib/proposalCard/layout";
  import { cardContext } from "./context";
  import PartValue from "./PartValue.svelte";

  let { drawn }: { drawn: DrawnPart } = $props();
  const card = cardContext();
  const html = $derived(drawn.part.kind === "html");
  const count = $derived(drawn.part.kind === "images" ? (drawn.value as readonly ImageValue[]).length : 0);
  let value = $state<PartValue>();
</script>

<section class="sp-part" data-part={drawn.part.id} data-kind={drawn.part.kind} data-lead={drawn.lead || undefined}>
  {#if drawn.label !== null || (html && !card.still)}
    <div class="sp-label">
      <span>{drawn.label ?? ""}</span>
      {#if count > 1}<em>{count}</em>{/if}
      {#if html && !card.still}
        <button type="button" class="sp-full" title="Full screen" aria-label={`Show ${drawn.part.label} on the full screen`}
          onclick={() => value?.openFull()}>
          <svg class="sp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" /></svg>
        </button>
      {/if}
    </div>
  {/if}
  {#if html && card.edited}<p class="sp-note">This part is from before the edit.</p>{/if}
  <PartValue bind:this={value} part={drawn.part} value={drawn.value} as={drawn.as} />
</section>
