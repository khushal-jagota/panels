<script lang="ts">
  /** One part of a proposal, under its label. */
  import type { DrawnPart, ImageValue } from "../../lib/proposalCard/layout";
  import type { PartPath } from "../../lib/proposalCard/partEdit";
  import { cardContext, editMarks } from "./context";
  import OpenPageButton from "./OpenPageButton.svelte";
  import PartValue from "./PartValue.svelte";

  let { drawn, within = "", path = [drawn.part.id] }: { drawn: DrawnPart; within?: string; path?: PartPath } = $props();
  const card = cardContext();
  const html = $derived(drawn.part.kind === "html");
  const optional = $derived(Boolean(card.editing && drawn.part.optional));
  const count = $derived(drawn.part.kind === "images" ? (drawn.value as readonly ImageValue[]).length : 0);
  let value = $state<PartValue>();
</script>

<section class="sp-part" data-part={drawn.part.id} data-kind={drawn.part.kind} data-lead={drawn.lead || undefined} data-optional={optional || undefined} {...editMarks(card, drawn.part, within)}>
  {#if drawn.label !== null || (html && !card.still && !card.editing)}
    <div class="sp-label">
      <span>{drawn.label ?? ""}</span>
      {#if count > 1}<em>{count}</em>{/if}
      {#if optional}<em>Optional</em>{/if}
      {#if html && !card.still && !card.editing}
        <OpenPageButton name={drawn.part.label} onclick={(event) => value?.openPage(event)} />
      {/if}
    </div>
  {/if}
  {#if html && card.edited}<p class="sp-note">This part is from before the edit.</p>{/if}
  <PartValue bind:this={value} part={drawn.part} value={drawn.value} as={drawn.as} {path} />
</section>
