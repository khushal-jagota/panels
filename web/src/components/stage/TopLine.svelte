<script lang="ts">
  import type { Snippet } from "svelte";
  import { liftTopLine, wideLayout } from "../../lib/stage/frame.svelte";

  let { children }: { children: Snippet } = $props();
  $effect(() => {
    if (wideLayout.current) return liftTopLine(children);
  });
</script>

{#if !wideLayout.current}{@render children()}{/if}
