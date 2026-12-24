<script lang="ts">
  /** HTML that stands in the text of a proposal, as wide as the text. */
  import "./card.css";
  import FullScreenButton from "./FullScreenButton.svelte";
  import SealedFrame from "./SealedFrame.svelte";

  let { address, name }: { address: string; name: string } = $props();
  const title = $derived(name || "HTML");
  let frame = $state<SealedFrame>();
</script>

<div class="sp-card live-page" data-live-page={address}>
  <section class="sp-part" data-kind="html">
    <div class="sp-label"><span>{name}</span><FullScreenButton name={title} onclick={() => frame?.openFull()} /></div>
    <SealedFrame bind:this={frame} id={address} {title} part inText />
  </section>
</div>

<style>
  .live-page { display:block; margin:var(--space-3) 0; text-align:left; white-space:normal; }
  .live-page .sp-label { max-width:none; }
  .live-page :global(.sp-html[data-part]) { max-width:none; }
</style>
