<script lang="ts">
  /** The User's still face at one size. It repaints when the theme changes. */
  import { appearance } from "../../lib/appearance.svelte";
  import { canvasPixels } from "../../lib/avatars/felt";
  import { paintUser } from "../../lib/avatars/user";

  let { size }: {
    /** The displayed size in CSS pixels, 20 to 28. */
    size: number;
  } = $props();

  let canvas = $state<HTMLCanvasElement>();
  $effect(() => { if (canvas) paintUser(canvas, size, appearance.theme); });
</script>

<canvas bind:this={canvas} class="felt-avatar" data-user-avatar width={canvasPixels(size)} height={canvasPixels(size)} style:width={`${size}px`} style:height={`${size}px`} aria-hidden="true"></canvas>

<style>
  .felt-avatar { display:block; flex:none; }
</style>
