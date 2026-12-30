<script lang="ts">
  /** A proposal of any shape. It needs only the data of the card: the parts, their values and the
   *  design. One text without a design is the text itself. */
  import { onDestroy, untrack } from "svelte";
  import { is_one_text } from "../../../../server/tickets/logic/proposal_parts/contracts.ts";
  import { markdownLinkHrefs } from "../../lib/markdownPipeline";
  import { openMediaViewer } from "../../lib/mediaViewer.svelte";
  import { pictureData } from "../../lib/proposalCard/filedHtml";
  import { cardPictures } from "../../lib/proposalCard/pictures";
  import { designSource, isClosedDesign } from "../../lib/proposalCard/designSource";
  import { cardRows, cardValue, type CardValues, type FileValue, type CardRow, type ProposalCard, type ProposalPart } from "../../lib/proposalCard/layout";
  import TextWithPictures from "../TextWithPictures.svelte";
  import "./card.css";
  import "../../lib/proposalCard/fold.css";
  import CardPart from "./CardPart.svelte";
  import { setCardContext, type PartEditor } from "./context";
  import SealedFrame from "./SealedFrame.svelte";

  let { card, proposalId, editing = false, edit }: { card: ProposalCard; proposalId?: string; editing?: boolean; edit?: PartEditor } = $props();
  // A new card is a new component. Its values change under it only while a person edits its parts.
  const first = untrack(() => card);
  const shown = $derived(editing || edit ? card : first);
  const text = $derived(!editing && !card.design && is_one_text(card.structure) ? cardValue(card.values, card.structure[0]!.id) : undefined);

  function linksOf(parts: readonly ProposalPart[], values: CardValues): string[] {
    return parts.flatMap((part) => {
      const value = cardValue(values, part.id);
      if (value === undefined) return [];
      if (part.kind === "text" || part.kind === "anything") return markdownLinkHrefs(value as string);
      if (part.kind === "table") return (value as string[][]).flat().flatMap(markdownLinkHrefs);
      if (part.kind === "file") return [(value as FileValue).address];
      return part.kind === "items" ? (value as CardValues[]).flatMap((item) => linksOf(part.parts, item)) : [];
    });
  }
  const pictures = $derived(cardPictures(shown.structure, shown.values));
  const reads = new AbortController();
  onDestroy(() => reads.abort());
  const previews = new Map<number, string>();
  function original(index: number) {
    const address = previews.get(index);
    if (!address) return;
    previews.delete(index);
    return pictureData(address, reads.signal);
  }
  function openPicture(address: string, from: HTMLElement | null): void {
    const at = pictures.findIndex((picture) => picture.href === address);
    if (at >= 0) openMediaViewer(pictures, at, from);
  }
  setCardContext({ get edited() { return shown.edited_at !== null; }, editing: untrack(() => editing), edit: untrack(() => edit), openPicture });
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

{#if text !== undefined}<TextWithPictures text={String(text)} />{:else}
<div class="sp-box">
  {#if design}
    {#key editing && JSON.stringify([design, shown.structure])}<SealedFrame id={design} heightKey={proposalId} pictures={pictures.length} title="Proposal" read={() => designSource(shown, design, previews, reads.signal)} isClosed={() => isClosedDesign(shown, design)} files={new Set(linksOf(shown.structure, shown.values))}
      {original} onpicture={(at) => { if (!editing && pictures[at]) openMediaViewer(pictures, at, null); }}>
      {#snippet instead()}{@render standard()}{/snippet}
    </SealedFrame>{/key}
  {:else}{@render standard()}{/if}
</div>
{/if}
