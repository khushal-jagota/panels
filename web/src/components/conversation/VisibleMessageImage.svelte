<script lang="ts">
  import { observeVisibleContent, resetVisibleContentHeight } from '../../lib/visibleContent';
  import { openMediaViewer } from '../../lib/mediaViewer.svelte';
  import { mediaFrame, type MediaSize } from '../../lib/mediaFrame';
  import ChatMediaImage from "./ChatMediaImage.svelte";
  let host: HTMLDivElement;
  let { src, alt, outgoing, size = null, backdrop }: {
    src: () => string;
    alt: string;
    outgoing: boolean;
    size?: MediaSize | null;
    backdrop?: string;
  } = $props();
  let visible = $state(false);
  const frame = $derived(mediaFrame(size));
  function visibility(element: HTMLElement, _identity: () => string) {
    const stop = observeVisibleContent(element, next => { visible = next; });
    return { destroy: stop, update() { resetVisibleContentHeight(element); } };
  }
</script>
<div class="c2-piece-image-slot" data-conversation-image-slot bind:this={host} use:visibility={src}>
  <button type="button" class="file-preview-media" data-media-open="image" aria-label={`Open ${alt}`}
    data-media-frame={frame.kind} style={frame.style}
    onclick={event => openMediaViewer({ href: src(), label: alt, kind: "image", downloadName: alt }, event.currentTarget)}>
    {#if backdrop}<img class="file-preview-backdrop" src={backdrop} alt="" aria-hidden="true" />{/if}
    {#if visible}
      <ChatMediaImage href={src()} kind="image" {alt} {outgoing} preview={!outgoing} hasBackdrop={Boolean(backdrop)}
        inView={() => host?.dataset.visibleContentState === "active"} />
    {/if}
  </button>
</div>
<style>
  .c2-piece-image-slot { margin-block: var(--cv-s2); }
  .c2-piece-image-slot :global(.file-preview-media:focus-visible) { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: var(--cv-focus-offset); }
  :global(.file-preview-grid) > .c2-piece-image-slot { margin: 0; min-width: 0; }
</style>
