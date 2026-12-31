<script lang="ts">
  /** What a part holds, in the form of its kind. */
  import { byteSizeText } from "../../lib/byteSize";
  import { renderMarkdownToElement } from "../../lib/markdownPipeline";
  import { pictureLimitStyle } from "../../lib/pictureSize";
  import { FRAME_SEAL } from "../../lib/proposalCard/frame";
  import { itemRows, numberText, tableForm, type CardValue, type CardValues, type FileValue, type ImageValue, type ProposalPart } from "../../lib/proposalCard/layout";
  import type { PartPath } from "../../lib/proposalCard/partEdit";
  import PictureStrip from "../PictureStrip.svelte";
  import TextWithPictures from "../TextWithPictures.svelte";
  import CardPart from "./CardPart.svelte";
  import { cardContext, editMarks } from "./context";
  import PartEdit from "./PartEdit.svelte";
  import PartValue from "./PartValue.svelte";
  import SealedFrame from "./SealedFrame.svelte";

  let { part, value, as = "", path = [part.id] }: { part: ProposalPart; value: CardValue; as?: string; path?: PartPath } = $props();
  const card = cardContext();
  const text = $derived(String(value));
  const images = $derived(value as readonly ImageValue[]);
  const file = $derived(value as FileValue);
  const rows = $derived(value as readonly (readonly string[])[]);
  const source = (address: string) => card.still?.picture(address) ?? address;

  /** Words and numbers alone hold no Markdown. A large table then opens without a pause. */
  const PLAIN = /^(?!\d+\.(?: |$))[\p{L}\p{N}]+(?:[,:-][\p{L}\p{N}]+)*[,:.%]?(?: [\p{L}\p{N}]+(?:[,:-][\p{L}\p{N}]+)*[,:.%]?)*$/u;
  /** Markdown of one line, without the paragraph around it. */
  function inline(markdown: string): string {
    if (PLAIN.test(markdown)) return markdown;
    const root = renderMarkdownToElement(markdown);
    return (root.children.length === 1 && root.firstElementChild?.tagName === "P" ? root.firstElementChild : root).innerHTML;
  }

  const downloadName = (address: string) => decodeURIComponent(address.split("/").at(-1) ?? "");

  const viewed = (image: ImageValue) => ({ href: image.address, label: image.caption || part.label, kind: "image" as const, downloadName: downloadName(image.address) });

  let at = $state(0);
  /** The dots under a strip name the item that stands first. */
  function follow(event: Event): void {
    const track = event.currentTarget as HTMLElement;
    const start = track.getBoundingClientRect().left;
    const end = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
    const places = [...track.children].map((child) => Math.abs(child.getBoundingClientRect().left - start));
    at = end ? places.length - 1 : places.indexOf(Math.min(...places));
  }

  let frame = $state<SealedFrame>();
  export function openPage(event: MouseEvent): void { frame?.openPage(event); }
</script>

{#snippet dots(count: number)}
  {#if as === "strip" && count > 1 && !card.still}
    <div class="sp-dots" aria-hidden="true">{#each { length: count } as _, index}<i class:on={index === at}></i>{/each}</div>
  {/if}
{/snippet}

{#snippet cellWords(cell: string, row: number, column: number, copy: string)}
  {#if card.edit && part.kind === "table"}<PartEdit edit={card.edit} path={[...path, row, column]} value={cell} label={`${part.columns[column]}, row ${row + 1}`} markdown {copy} />
  {:else}{@html inline(cell || (copy ? "–" : ""))}{/if}
{/snippet}

{#if part.kind === "text" || part.kind === "anything"}
  <div class="sp-text">
    {#if card.still}{@html renderMarkdownToElement(text).outerHTML}
    {:else if card.edit}<PartEdit edit={card.edit} {path} value={text} label={part.label} markdown multiline />
    {:else}<TextWithPictures {text} />{/if}
  </div>
{:else if part.kind === "number"}
  {@const shown = numberText(part, text)}
  <div class="sp-figure">{#if card.edit}<PartEdit edit={card.edit} {path} value={shown.text} label={part.label} />{:else}{shown.text}{/if}{#if shown.unit}<small>{shown.unit}</small>{/if}</div>
{:else if part.kind === "choice"}
  <div class="sp-figure">{#if card.edit}<PartEdit edit={card.edit} {path} value={text} label={part.label} options={part.options} />{:else}{text}{/if}</div>
{:else if part.kind === "table"}
  {@const form = tableForm(part.columns, rows)}
  <div class="sp-table-box">
    <table class="sp-table" data-blocks={form.blocks || undefined}>
      <thead><tr>{#each part.columns as column, index}<th class:n={form.numeric[index]}>{column}</th>{/each}</tr></thead>
      <tbody>
        {#each rows as row, at}<tr>{#each row as cell, index}<td class:n={form.numeric[index]}>{@render cellWords(cell, at, index, "")}</td>{/each}</tr>{/each}
      </tbody>
    </table>
    {#if form.blocks}
      <div class="sp-rows" data-pairs={form.pairs || undefined}>
        {#each rows as row, at}
          <div>
            <b>{#if row[0] || card.edit}{@render cellWords(row[0] ?? "", at, 0, "block")}{/if}</b>
            <dl>{#each part.columns.slice(1) as column, index}{@const cell = row[index + 1]}
              {#if cell || form.pairs}<dt>{column}</dt><dd>{@render cellWords(cell ?? "", at, index + 1, "block")}</dd>{/if}{/each}</dl>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{:else if part.kind === "images" && !card.still && as !== "cover"}
  <div class="sp-strip">
    <PictureStrip still={card.editing} wraps={as === "grid"} onopen={card.openPicture && ((item, from) => card.openPicture!(item.href, from))} items={images.map((image) => ({ ...viewed(image), caption: image.caption }))}>
      {#snippet caption(words)}{@html inline(words)}{/snippet}
    </PictureStrip>
  </div>
{:else if part.kind === "images"}
  <div class="sp-images" data-as={as}>
    <div class="sp-track">
      {#each images as image}
        <figure>
          {#if card.still}
            <img src={source(image.address)} alt={image.caption} style={as === "cover" ? undefined : pictureLimitStyle(card.still.size(image.address))} />
          {:else}
            <button type="button" class="sp-picture" tabindex={card.editing ? -1 : undefined} aria-label={`Open ${image.caption || part.label}`}
              onclick={(event) => card.openPicture?.(image.address, event.currentTarget)}>
              <img src={image.address} alt={image.caption} />
            </button>
          {/if}
          {#if image.caption}<figcaption>{@html inline(image.caption)}</figcaption>{/if}
        </figure>
      {/each}
    </div>
  </div>
{:else if part.kind === "file"}
  <a class="sp-file" href={file.address} tabindex={card.editing ? -1 : undefined}>
    <svg class="sp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5L12.5 6v7.5H4zM9 2.5V6h3.5" /></svg>
    <span>{part.label}</span><small>{file.name}, {byteSizeText(file.byte_count)}</small>
  </a>
{:else if part.kind === "html"}
  {@const address = (value as { address: string }).address}
  {#if card.still}
    <iframe data-regular-staff-frame title={part.label} sandbox={FRAME_SEAL} srcdoc={card.still.page(address)}></iframe>
  {:else}
    {#key address}<SealedFrame bind:this={frame} id={address} title={part.label} part />{/key}
  {/if}
{:else if part.kind === "items"}
  {@const items = value as readonly CardValues[]}
  <div class="sp-items" data-as={as} data-n={items.length}>
    <div class="sp-track" onscroll={follow}>
      {#each items as item, index}
        {@const drawn = itemRows(part.parts, item)}
        <article class="sp-item">
          {#if drawn.images}
            {#if card.editing}<CardPart drawn={{ ...drawn.images, label: null }} within={part.id} />
            {:else}<PartValue part={drawn.images.part} value={drawn.images.value} as={drawn.images.as} />{/if}
          {/if}
          {#if drawn.title}<div class="sp-item-title" {...editMarks(card, drawn.title.part, part.id)}>
            {#if card.edit}<PartEdit edit={card.edit} path={[...path, index, drawn.title.part.id]} value={String(drawn.title.value)} label={drawn.title.part.label} markdown />
            {:else}{@html inline(String(drawn.title.value))}{/if}</div>{/if}
          {#each drawn.rows as row}
            {#if row.kind === "facts"}
              <div class="sp-facts">{#each row.parts as fact}<CardPart drawn={fact} within={part.id} path={[...path, index, fact.part.id]} />{/each}</div>
            {:else}<CardPart drawn={row.part} within={part.id} path={[...path, index, row.part.part.id]} />{/if}
          {/each}
        </article>
      {/each}
    </div>
    {@render dots(items.length)}
  </div>
{/if}
