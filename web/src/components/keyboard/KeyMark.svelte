<script lang="ts">
  /** The key of a button, on the button. */
  import { keyCap } from "../../lib/keyboard/shortcuts";
  import { wideLayout } from "../../lib/stage/frame.svelte";
  let { glyph, shown = true }: { glyph: string; shown?: boolean } = $props();
</script>
{#if wideLayout.current}<kbd class="key-mark" class:gone={!shown} aria-hidden="true">{keyCap(glyph)}</kbd>{/if}
<style>
  .key-mark { margin-left:7px; color:inherit; opacity:.5; font:500 12px/1 var(--font-ui); transition:opacity var(--motion-base) var(--motion-ease); }
  .gone { opacity:0; }
  @media (hover:none) { .key-mark { display:none; } }
</style>
