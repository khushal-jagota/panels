<script lang="ts">
  import type { Snippet } from "svelte";
  import { deckItemIn, deckItemOut, type Deck } from "../lib/review/deckMotion";

  let { deck, view, final = false, element = $bindable(null), children }: {
    deck: Deck;
    view: string;
    final?: boolean;
    element?: HTMLElement | null;
    children: Snippet;
  } = $props();

  // Derive the key where it is read: a counter written from an effect draws the view twice and
  // leaves at once.
  let appearance = 0;
  let lastView: string | null = null;
  const key = $derived.by(() => {
    if (lastView !== null && view !== lastView) appearance += 1;
    lastView = view;
    return `${view}:${appearance}`;
  });
</script>

{#key key}
  <div class="deck-item" class:deck-item--final={final} data-deck-item bind:this={element}
    in:deckItemIn={{ deck }} out:deckItemOut={{ deck }}>
    {@render children()}
  </div>
{/key}

<style>
  .deck-item--final { flex:1; min-height:0; display:flex; flex-direction:column; width:100%; max-width:calc(var(--measure-index) + var(--page-gutter)*2); margin-inline:auto; }
</style>
