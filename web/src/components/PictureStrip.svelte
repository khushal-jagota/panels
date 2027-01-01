<script module lang="ts">
  import type { MediaSize } from "../lib/mediaFrame";

  /** The size of each picture that loaded without one, so that its next strip has its place at once. */
  const seenSizes = new Map<string, MediaSize>();
</script>

<script lang="ts">
  /** The pictures and films of one text, in one row that scrolls sideways. One alone does not scroll. */
  import { untrack, type Snippet } from "svelte";
  import type { StripItem } from "../lib/mediaViewer.svelte";
  import { openMediaViewer } from "../lib/mediaViewer.svelte";
  import { pictureBoxes, STRIP_GAP } from "../lib/pictureStrip";
  import { observeVisibleContent, resetVisibleContentHeight } from "../lib/visibleContent";
  import PictureComparison from "./PictureComparison.svelte";
  import PictureStrip from "./PictureStrip.svelte";
  import PictureTile from "./PictureTile.svelte";

  let { items, backdrops, caption, still = false, wraps = false, onopen }: {
    items: readonly StripItem[];
    /** This browser's own copy of an attached picture, by its place in the message. */
    backdrops?: ReadonlyMap<number, string>;
    /** How a caption is drawn, if it is more than plain text. */
    caption?: Snippet<[string]>;
    /** A person edits the parts around it, and a press opens nothing. */
    still?: boolean;
    /** Rows below each other, and nothing scrolls. */
    wraps?: boolean;
    /** Opens a picture in place of the view of this strip alone. */
    onopen?: (item: StripItem, from: HTMLElement | null) => void;
  } = $props();

  // Keep the original indices for links and for the full picture viewer.
  const groups = $derived.by(() => {
    const result: { from: number; to: number; comparison: boolean }[] = [];
    let from = 0;
    for (let i = 0; i + 1 < items.length; i++) {
      const a = items[i]!, b = items[i + 1]!;
      if (a.kind !== "image" || b.kind !== "image" || a.caption !== "Compare before" || b.caption !== "Compare after") continue;
      if (from < i) result.push({ from, to: i, comparison: false });
      from = i + 2;
      result.push({ from: i, to: from, comparison: true });
    }
    if (from && from < items.length) result.push({ from, to: items.length, comparison: false });
    return result;
  });

  let track = $state<HTMLElement>();
  let clip = $state(0);
  let bleed = $state(0);
  let loaded = $state.raw<ReadonlyMap<string, MediaSize>>(new Map());
  const sizes = $derived(items.map(item => item.size ?? loaded.get(item.href) ?? seenSizes.get(item.href) ?? null));
  // Before the first measure, a phone is the safe guess.
  const column = $derived(clip ? clip - bleed : 358);
  const boxes = $derived(pictureBoxes(sizes, column, clip || column, wraps));
  const rowHeight = $derived(Math.max(0, ...boxes.map(box => box.height)));

  function measured(href: string, size: MediaSize): void {
    if (seenSizes.size > 500) seenSizes.clear();
    seenSizes.set(href, size);
    loaded = new Map(loaded).set(href, size);
  }

  $effect.pre(() => {
    if (!track) return;
    const read = () => {
      clip = track!.clientWidth;
      bleed = parseFloat(getComputedStyle(track!).paddingRight) || 0;
      follow();
    };
    untrack(read);
    const observer = new ResizeObserver(read);
    observer.observe(track);
    return () => observer.disconnect();
  });

  const starts = $derived(boxes.map((_, index) => boxes.slice(0, index).reduce((sum, box) => sum + box.width + STRIP_GAP, 0)));

  let host: HTMLElement;
  let visible = $state(false);
  /** The last picture that the reader reached. The one after it loads too. */
  let reached = $state(-1);
  let before = $state(false);
  let after = $state(false);
  const scrolls = $derived(before || after);
  function follow(): void {
    if (!track) return;
    before = track.scrollLeft > 2;
    const edge = track.scrollLeft + track.clientWidth;
    after = edge < track.scrollWidth - 2;
  }
  function reach(): void {
    if (!track?.clientWidth) return;
    if (wraps) { reached = items.length; return; }
    const edge = track.scrollLeft + track.clientWidth;
    reached = Math.max(reached, starts.findLastIndex(start => start < edge));
  }
  // A phone opens a chat from a few pixels wide, where every picture is in view for a moment.
  $effect(() => {
    boxes;
    follow();
    const settled = setTimeout(reach, 200);
    return () => clearTimeout(settled);
  });
  $effect(() => { boxes; resetVisibleContentHeight(host); });
  function visibility(element: HTMLElement) {
    return { destroy: observeVisibleContent(element, next => { visible = next; }) };
  }

  function move(by: 1 | -1): void {
    if (!track) return;
    const here = track.scrollLeft;
    const to = by === 1 ? starts.find(start => start > here + 4) : starts.findLast(start => start < here - 4);
    if (to === undefined) return;
    track.scrollTo({ left: to, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  function key(event: KeyboardEvent): void {
    if (!scrolls || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    event.stopPropagation();
    move(event.key === "ArrowRight" ? 1 : -1);
  }

  const viewable = $derived(items.filter(item => !item.sending));
  export function open(index: number, from: HTMLElement | null): void {
    if (still) return;
    if (onopen) onopen(items[index]!, from);
    else openMediaViewer(viewable, viewable.indexOf(items[index]!), from);
  }
</script>

<div class="picture-strip" class:wraps bind:this={host} use:visibility data-picture-strip={items.length}>
  {#if groups.length && !still}
    <div class="comparisons">
      {#each groups as group (group.from)}
        {#if group.comparison}
          {@const a = items[group.from]!}
          {@const b = items[group.from + 1]!}
          {#key a.href + "\n" + b.href}
            <PictureComparison before={a} after={b} loads={visible} onopen={(side, from) => open(group.from + side, from)} />
          {/key}
        {:else}
          <PictureStrip items={items.slice(group.from, group.to)} {wraps} {caption} {backdrops}
            onopen={(item, from) => open(items.indexOf(item), from)} />
        {/if}
      {/each}
    </div>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div class="picture-track" bind:this={track} onscroll={() => { follow(); reach(); }} onkeydown={key} style:gap={`${STRIP_GAP}px`}
      role="group" aria-label={items.length > 1 ? `${items.length} pictures` : undefined} tabindex={scrolls && !still ? 0 : undefined}>
      {#each items as item, index (index)}
        <figure style:width={`${boxes[index]!.width}px`}>
          <div class="preview" style:height={`${rowHeight}px`}>
            <PictureTile {item} box={boxes[index]!} {still} backdrop={item.at == null ? undefined : backdrops?.get(item.at)}
              loads={visible && index <= reached + 1} onScreen={() => host?.dataset.visibleContentState === "active"}
              onSize={size => { if (!item.size) measured(item.href, size); }} onOpen={from => open(index, from)} />
          </div>
          {#if item.caption}<figcaption>{#if caption}{@render caption(item.caption)}{:else}{item.caption}{/if}</figcaption>{/if}
        </figure>
      {/each}
    </div>
    {#each [{ by: -1, on: before, label: "Previous picture", path: "M10 3.5 5.5 8l4.5 4.5" }, { by: 1, on: after, label: "Next picture", path: "M6 3.5 10.5 8 6 12.5" }] as const as arrow (arrow.by)}
      {#if arrow.on && !still}
        <button type="button" class="picture-arrow" class:is-next={arrow.by === 1} tabindex="-1" aria-label={arrow.label}
          style:top={`${rowHeight / 2}px`} onclick={() => move(arrow.by)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d={arrow.path} /></svg>
        </button>
      {/if}
    {/each}
  {/if}
</div>

<style>
  .comparisons { display: flex; flex-direction: column; gap: 14px; }
  .picture-strip { position: relative; width: 100%; min-width: 0; }
  .picture-track {
    display: flex;
    align-items: flex-start;
    overflow: auto hidden;
    margin-right: calc(-1 * var(--card-bleed, 0px));
    padding-right: var(--card-bleed, 0px);
    scroll-snap-type: x proximity;
    scrollbar-width: none;
  }
  .picture-track::-webkit-scrollbar { display: none; }
  .picture-track:focus { outline: 0; }
  .picture-track:focus-visible { outline: var(--focus-width) solid var(--focus-ring); outline-offset: calc(var(--focus-width) * -1); border-radius: 10px; }
  .wraps > .picture-track { flex-wrap: wrap; row-gap: 16px !important; overflow: visible; margin-right: 0; padding-right: 0; }
  figure { flex: none; min-width: 0; margin: 0; scroll-snap-align: start; }
  .preview { display: grid; align-items: center; }
  figcaption { margin-top: 6px; color: var(--tone-secondary); font-size: 12.5px; line-height: 17px; overflow-wrap: anywhere; }
  .picture-arrow {
    position: absolute;
    left: 8px;
    translate: 0 -50%;
    display: none;
    place-items: center;
    width: 32px;
    height: 32px;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--media-play-fill);
    box-shadow: inset 0 0 0 var(--border-hairline) var(--media-play-edge);
    color: var(--media-overlay-text);
    cursor: pointer;
  }
  .picture-arrow.is-next { left: auto; right: calc(8px - var(--card-bleed, 0px)); }
  .picture-arrow svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  @media (hover: hover) and (pointer: fine) {
    .picture-strip:is(:hover, :focus-within) > .picture-arrow { display: grid; }
  }
</style>
