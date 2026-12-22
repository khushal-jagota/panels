<script lang="ts">
  /** Every page's top line: where the page lives on the left, the actions of what is on
   *  screen on the right. It never wraps. */
  import type { ComponentProps, Snippet } from "svelte";
  import TopLine from "../stage/TopLine.svelte";
  import PageLinePlace from "./PageLinePlace.svelte";

  let { controls, width = $bindable(0), foldControls = false, placeOnPage = false, ...place }: ComponentProps<typeof PageLinePlace> & {
    controls?: Snippet;
    width?: number;
    /** Fold the controls into "•••", last first, when the line is too narrow for them. Off
     *  where the controls are a menu or a dialog's trigger that always fits. */
    foldControls?: boolean;
    /** The page shows its place itself, so the line holds only the controls. */
    placeOnPage?: boolean;
  } = $props();
</script>

<!-- In the wide layout the line stands at the top of the page panel. -->
<TopLine>
  <div class="page-line" data-page-line bind:clientWidth={width}>
    {#if !placeOnPage}<PageLinePlace {...place} />{/if}
    {#if controls}<div class="page-line-controls" data-top-line-actions={foldControls || undefined}>{@render controls()}</div>{/if}
  </div>
</TopLine>

<style>
  .page-line { display:flex; align-items:center; gap:var(--space-3); height:var(--page-band-height); }
  /* The ••• glyph ends on the column's edge, its hover fill reaching past it. */
  .page-line-controls { display:flex; flex:none; margin-left:auto; align-items:center; gap:var(--space-1); margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
</style>
