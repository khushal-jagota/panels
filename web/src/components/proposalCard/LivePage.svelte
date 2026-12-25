<script lang="ts">
  /** HTML that stands in the text of a proposal or on a page of the page kit, as wide as its place. */
  import "./card.css";
  import FullScreenButton from "./FullScreenButton.svelte";
  import SealedFrame from "./SealedFrame.svelte";

  let { address = "", html, id = address, name, onPage = false }: {
    address?: string;
    /** HTML that is here already, such as in a chat message. */
    html?: string;
    /** Names HTML that has no address of its own. */
    id?: string;
    name: string;
    onPage?: boolean;
  } = $props();
  let frame = $state<SealedFrame>();
  export const pressedJustNow = (): boolean => frame?.pressedJustNow() ?? false;
</script>

<div class="sp-card live-page" class:on-page={onPage} data-live-page={id}>
  <section class="sp-part" data-kind="html">
    <div class="sp-label"><span>{name}</span><FullScreenButton name={name || "HTML"} onclick={() => frame?.openFull()} /></div>
    <SealedFrame bind:this={frame} {id} {address} {html} title={name} part inText scrolls={onPage} />
  </section>
</div>

<style>
  .live-page { display:block; margin:var(--space-3) 0; text-align:left; white-space:normal; }
  .live-page.on-page { margin:0; }
  .live-page .sp-label { max-width:none; }
  .live-page :global(.sp-html[data-part]) { max-width:none; }
</style>
