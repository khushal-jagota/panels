<script lang="ts">
  import type { ComponentProps, Snippet } from "svelte";
  import TopLine from "../stage/TopLine.svelte";
  import PageLinePlace from "./PageLinePlace.svelte";

  let { controls, width = $bindable(0), foldControls = false, placeOnPage = false, ...place }: ComponentProps<typeof PageLinePlace> & {
    controls?: Snippet;
    width?: number;
    foldControls?: boolean;
    placeOnPage?: boolean;
  } = $props();
</script>

<TopLine>
  <div class="page-line" data-page-line bind:clientWidth={width}>
    {#if !placeOnPage}<PageLinePlace {...place} />{/if}
    {#if controls}<div class="page-line-controls" data-top-line-actions={foldControls || undefined}>{@render controls()}</div>{/if}
  </div>
</TopLine>

<style>
  .page-line { display:flex; align-items:center; gap:var(--space-3); height:var(--page-band-height); }
  .page-line-controls { display:flex; flex:none; margin-left:auto; align-items:center; gap:var(--space-1); margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
</style>
