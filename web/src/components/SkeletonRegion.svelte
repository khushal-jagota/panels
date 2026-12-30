<script lang="ts">
  import { loadingRegion } from "../lib/pageMove/pageBody.svelte";
  import { onMount, type Snippet } from "svelte";
  import type { SkeletonShape, SkeletonLayout } from "../lib/skeleton/contracts";
  import { rowWidths, rowHeight, documentBlockHeight, documentBlockStep, documentHeadHeight,
    conversationPattern, conversationGap, reservation } from "../lib/skeleton/config";

  let { shape, loading = true, loadingText, layout = "flow", children }: {
    shape: SkeletonShape;
    loading?: boolean;
    loadingText: string;
    layout?: SkeletonLayout;
    children?: Snippet;
  } = $props();
  let region: HTMLElement;
  const progress = loadingRegion(() => loading, () => region);
  let height = $state(0);
  const reserved = $derived(reservation[shape]);
  const regionHeight = $derived(height || reserved);
  const rows = $derived(Math.ceil((regionHeight + rowHeight - 39) / rowHeight));
  const blocks = $derived(Math.max(1, Math.ceil((regionHeight + 60 - documentHeadHeight) / documentBlockStep)));
  const turns = $derived.by(() => {
    const result: typeof conversationPattern = [];
    let drawn = 0;
    while (drawn < regionHeight + 80) {
      const turn = conversationPattern[result.length % conversationPattern.length];
      result.push(turn);
      drawn += turn.height + conversationGap;
    }
    return result.reverse();
  });

  onMount(() => {
    const observer = new ResizeObserver(([entry]) => { height = entry.contentRect.height; });
    observer.observe(region);
    return () => {
      observer.disconnect();
    };
  });
</script>

<!-- Keep the live announcement outside the busy subtree; its stable node also announces later
     waits after an idle interval. -->
<span class="skeleton-status" role="status">{(loading || progress.holding) && progress.announced ? loadingText : ""}</span>
<svelte:element this={shape === "inline" ? "span" : "div"} bind:this={region} class="resource skeleton-region" class:skeleton-region--fill={layout === "fill"}
  class:skeleton-region--inline={shape === "inline"} data-active={loading || progress.holding || undefined}
  data-shape={shape} aria-busy={loading || progress.holding} style:--skeleton-reservation={`${reserved}px`}>
  {#key progress.wait}
  {#if (loading || progress.holding) && progress.visible}
    <svelte:element this={shape === "inline" ? "span" : "div"} class="resource-state skeleton" class:skeleton--up={shape === "conversation"}
      class:skeleton--inline={shape === "inline"} aria-hidden="true">
      {#if shape === "rows"}
        <div class="skeleton-rows"><div class="skeleton-rows-head"></div>
        <div class="skeleton-rows-body">
          {#each Array(rows) as _, index}
            <div class="skeleton-list-row"><span class="skeleton-row"><span class="skeleton-line" style:width={rowWidths[index % rowWidths.length]}></span></span><span class="skeleton-row-mark"></span></div>
          {/each}
        </div>
        </div>
      {:else if shape === "document"}
        <div class="skeleton-document">
          <div class="skeleton-document-eyebrow"><span class="skeleton-row skeleton-row--eyebrow"><span class="skeleton-line skeleton-line--xs" style="width:130px"></span></span></div>
          <div class="skeleton-document-title"><span class="skeleton-row skeleton-row--title"><span class="skeleton-line skeleton-line--title" style="width:74%"></span></span></div>
          <div class="skeleton-document-meta"><span class="skeleton-row skeleton-row--ui"><span class="skeleton-line" style="width:210px"></span></span></div>
          {#each Array(blocks) as _}<div class="skeleton-block skeleton-document-block" style:height={`${documentBlockHeight}px`}></div>{/each}
        </div>
      {:else if shape === "conversation"}
        <div class="skeleton-thread">
          {#each turns as turn}<div class="skeleton-block" style:height={`${turn.height}px`} style:width={turn.user ? "46%" : "100%"} style:align-self={turn.user ? "flex-end" : "stretch"}></div>{/each}
        </div>
      {:else if shape === "inline"}
        <span class="skeleton-inline"></span>
      {:else}
        <div class="skeleton-block skeleton-whole-block"></div>
      {/if}
    </svelte:element>
  {/if}
  {#if !loading && !progress.holding}
    <svelte:element this={shape === "inline" ? "span" : "div"} class="skeleton-content" class:skeleton-content--inline={shape === "inline"} class:resource-state={layout === "fill"}>
      {@render children?.()}
    </svelte:element>
  {/if}
  {/key}
</svelte:element>
