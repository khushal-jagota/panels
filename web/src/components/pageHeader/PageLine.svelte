<script lang="ts">
  import type { ComponentProps, Snippet } from "svelte";
  import StageTopLine from "../stage/StageTopLine.svelte";
  import TopLine from "../stage/TopLine.svelte";
  import PageLinePlace from "./PageLinePlace.svelte";

  let { controls, width = $bindable(0), foldControls = false, onCard = false, ...place }: ComponentProps<typeof PageLinePlace> & {
    controls?: Snippet;
    width?: number;
    foldControls?: boolean;
    onCard?: boolean;
  } = $props();
</script>

{#snippet row()}
  <div class="page-line" data-page-line bind:clientWidth={width}>
    <PageLinePlace {...place} />
    {#if controls}<div class="page-line-controls" data-top-line-actions={foldControls || undefined}>{@render controls()}</div>{/if}
  </div>
{/snippet}

{#if onCard}
  <StageTopLine children={row} />
{:else}
  <TopLine children={row} />
{/if}

<style>
  .page-line { display:flex; align-items:center; gap:var(--space-3); height:var(--page-band-height); }
  .page-line-controls { display:flex; flex:none; margin-left:auto; align-items:center; gap:var(--space-1); margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
</style>
