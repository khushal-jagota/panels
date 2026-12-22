<script lang="ts">
  import type { Snippet } from 'svelte';
  let { displayKey = null, registerDisplayNode, itemKey, rhythm = undefined, children }: {
      displayKey?: string | null;
      registerDisplayNode?: (key:string,node:HTMLElement)=>(()=>void);
      itemKey: string;
      rhythm?: 'first' | 'turn' | 'break' | 'same' | 'item' | 'meta' | 'block' | 'row' | 'none';
      children: Snippet;
  } = $props();
  function register(node: HTMLElement, key: string | null) {
    let cleanup = key ? registerDisplayNode?.(key,node) : undefined;
    return { update(next: string | null) { cleanup?.(); cleanup = next ? registerDisplayNode?.(next,node) : undefined; }, destroy() { cleanup?.(); } };
  }
</script>
<!-- Rows carry no provisional height, because it would make the thread's size depend on where
     the reader has already been. -->
<div use:register={displayKey} data-conversation-view-key={itemKey} data-conversation-display-key={displayKey ?? undefined} data-rhythm={rhythm} class:marker={rhythm === 'none'}>
  {@render children()}
</div>

<style>
  div { display: flex; flex-direction: column; min-width: 0; }
  div > :global(.skeleton-region[data-active]:not(.skeleton-region--fill):not(.skeleton-region--inline)) {
    display: flex;
    flex-direction: column;
  }
  .marker { height: 0; }
</style>
