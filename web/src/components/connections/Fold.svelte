<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { fold } from "../../lib/motion/fold";

  /* Content under a row. It is drawn at the first opening, and stays while it folds away. */
  let { open, id, children }: { open: boolean; id?: string; children: Snippet } = $props();
  let drawn = $state(untrack(() => open));
  $effect.pre(() => { if (open) drawn = true; });
</script>

<div class="fold" {id} inert={!open} use:fold={{ open, contentKey: null, onclosed: () => { drawn = false; } }}><div class="fold-inside">{#if drawn}{@render children()}{/if}</div></div>

<style>
  .fold { overflow:clip; overflow-clip-margin:6px; }
  .fold-inside { display:flow-root; }
</style>
