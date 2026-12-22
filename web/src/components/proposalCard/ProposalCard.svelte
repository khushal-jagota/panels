<script lang="ts">
  /** A proposal with parts, as a card. It needs only the data of the card: the parts, their values
   *  and the design. */
  import { untrack } from "svelte";
  import { markdownLinkHrefs } from "../../lib/markdownPipeline";
  import { designSource } from "../../lib/proposalCard/designSource";
  import { cardRows, cardValue, type CardValues, type FileValue, type CardRow, type ProposalCard, type ProposalPart } from "../../lib/proposalCard/layout";
  import "./card.css";
  import CardPart from "./CardPart.svelte";
  import { setCardContext } from "./context";
  import SealedFrame from "./SealedFrame.svelte";

  let { card, editing = false }: { card: ProposalCard; editing?: boolean } = $props();
  // A new card is a new component. Its values change under it only while a person edits its parts.
  const first = untrack(() => card);
  const shown = $derived(editing ? card : first);

  function linksOf(parts: readonly ProposalPart[], values: CardValues): string[] {
    return parts.flatMap((part) => {
      const value = cardValue(values, part.id);
      if (value === undefined) return [];
      if (part.kind === "text") return markdownLinkHrefs(value as string);
      if (part.kind === "table") return (value as string[][]).flat().flatMap(markdownLinkHrefs);
      if (part.kind === "file") return [(value as FileValue).address];
      return part.kind === "items" ? (value as CardValues[]).flatMap((item) => linksOf(part.parts, item)) : [];
    });
  }
  setCardContext({ edited: first.edited_at !== null, editing: untrack(() => editing) });
  const design = $derived(shown.design && "html" in shown.design ? shown.design.html : null);
  /** Its first part names a row, so a row that moves keeps its elements. */
  const rowKey = (row: CardRow): string =>
    row.kind + (row.kind === "part" ? row.part : row.kind === "columns" ? row.columns[0]![0]! : row.parts[0]!).part.id;
</script>

{#snippet standard()}
  <div class="sp-card">
    {#each cardRows(shown) as row (rowKey(row))}
      {#if row.kind === "part"}<CardPart drawn={row.part} />
      {:else if row.kind === "facts"}<div class="sp-facts">{#each row.parts as drawn}<CardPart {drawn} />{/each}</div>
      {:else if row.kind === "columns"}
        <div class="sp-columns">{#each row.columns as column}<div class="sp-card">{#each column as drawn}<CardPart {drawn} />{/each}</div>{/each}</div>
      {:else}
        <details class="sp-fold" open={editing}><summary>{row.title}</summary><div class="sp-card">{#each row.parts as drawn}<CardPart {drawn} />{/each}</div></details>
      {/if}
    {/each}
  </div>
{/snippet}

<div class="sp-box" data-proposal-card>
  {#if design}
    {#key editing && JSON.stringify([design, shown.structure])}<SealedFrame id={design} title="Proposal" read={() => designSource(shown, design)} files={new Set(linksOf(shown.structure, shown.values))}>
      {#snippet instead()}{@render standard()}{/snippet}
    </SealedFrame>{/key}
  {:else}{@render standard()}{/if}
</div>
