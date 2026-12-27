<script lang="ts">
  import type { Look } from "../../lib/avatars/avatars.svelte";
  import { paintSticker } from "../../lib/stickers/pictures";

  let { look }: { look: Look } = $props();
  let canvas: HTMLCanvasElement;
  $effect(() => {
    let current = true;
    void paintSticker(canvas, look, () => current).catch(() => undefined);
    return () => { current = false; };
  });
</script>

<span class="sticker-picture"><canvas bind:this={canvas} width="372" height="372" aria-hidden="true"></canvas></span>

<style>
  /* The canvas has its own filter for black and white. */
  .sticker-picture { display:block; filter:drop-shadow(0 1px 2px rgb(0 0 0 / 40%)); }
  canvas { display:block; width:100%; max-width:124px; aspect-ratio:1; margin:0 auto; }
</style>
