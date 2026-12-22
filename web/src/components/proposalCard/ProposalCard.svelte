<script lang="ts">
  /** A proposal with parts, as a card. It needs only the data of the card: the parts, their values
   *  and the design. */
  import { untrack } from "svelte";
  import { markdownLinkHrefs } from "../../lib/markdownPipeline";
  import { designSource } from "../../lib/proposalCard/designSource";
  import { cardRows, type CardValues, type FileValue, type ProposalCard, type ProposalPart } from "../../lib/proposalCard/layout";
  import "./card.css";
  import CardPart from "./CardPart.svelte";
  import { setCardContext } from "./context";
  import SealedFrame from "./SealedFrame.svelte";

  let { card }: { card: ProposalCard } = $props();
  // A new card is a new component. Its values never change under it.
  const shown = untrack(() => card);

  function linksOf(parts: readonly ProposalPart[], values: CardValues): string[] {
    return parts.flatMap((part) => {
      const value = values[part.id];
      if (value === undefined) return [];
      if (part.kind === "text") return markdownLinkHrefs(value as string);
      if (part.kind === "table") return (value as string[][]).flat().flatMap(markdownLinkHrefs);
      if (part.kind === "file") return [(value as FileValue).address];
      return part.kind === "items" ? (value as CardValues[]).flatMap((item) => linksOf(part.parts, item)) : [];
    });
  }
  const links = new Set(linksOf(shown.structure, shown.values));
  const edited = shown.edited_at !== null;
  setCardContext({ links, edited });
  const design = shown.design && "html" in shown.design ? shown.design.html : null;
</script>

{#snippet standard()}
  <div class="sp-card">
    {#each cardRows(shown) as row}
      {#if row.kind === "part"}<CardPart drawn={row.part} />
      {:else if row.kind === "facts"}<div class="sp-facts">{#each row.parts as drawn}<CardPart {drawn} />{/each}</div>
      {:else if row.kind === "columns"}
        <div class="sp-columns">{#each row.columns as column}<div class="sp-card">{#each column as drawn}<CardPart {drawn} />{/each}</div>{/each}</div>
      {:else}
        <details class="sp-fold"><summary>{row.title}</summary><div class="sp-card">{#each row.parts as drawn}<CardPart {drawn} />{/each}</div></details>
      {/if}
    {/each}
  </div>
{/snippet}

<div class="sp-box" data-proposal-card>
  {#if design}
    <SealedFrame id={design} title="Proposal" read={() => designSource(shown, design)} {links}>
      {#snippet instead()}{@render standard()}{/snippet}
    </SealedFrame>
  {:else}{@render standard()}{/if}
</div>
