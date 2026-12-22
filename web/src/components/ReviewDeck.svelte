<script lang="ts">
  import type { Snippet } from "svelte";
  import { deckItemIn, deckItemOut, type Deck } from "../lib/review/deckMotion";

  /** The one thing on the review screen: an item, or the final screen. Each is a whole page with
   *  its own scroll. When `view` changes the new one covers the old one. A change inside the same
   *  view moves nothing. */
  let { deck, view, final = false, character, children }: {
    deck: Deck;
    view: string;
    final?: boolean;
    /** What stands behind the item: the count of cards, or the final screen's square. */
    character: Snippet;
    children: Snippet;
  } = $props();

  // Every change of view is a new appearance. A view that comes back while its last copy is
  // still leaving must be a new element: the framework would reuse the old one, mid-exit.
  // The key is worked out where it is read, so a change of view draws the new item once. A
  // counter written from an effect would draw it twice, and the first copy would leave at once.
  let appearance = 0;
  let lastView: string | null = null;
  const key = $derived.by(() => {
    if (lastView !== null && view !== lastView) appearance += 1;
    lastView = view;
    return `${view}:${appearance}`;
  });
</script>

{#key key}
  <!-- The item arrives, and its place leaves. An item that leaves before it has arrived adds the
       two moves up, so neither has to start again halfway. -->
  <div class="deck-place">
    <div class="deck-item" data-deck-item in:deckItemIn out:deckItemOut={{ deck }}>
      <div class="review-character" aria-hidden="true">{@render character()}</div>
      <div class="review-scroll" data-deck-scroll data-page-scroll>
        <div class="review-screen" class:review-screen--final={final}>
          {#if final}<div class="final-column">{@render children()}</div>{:else}{@render children()}{/if}
        </div>
      </div>
    </div>
  </div>
{/key}

<style>
  /* The page swipe's own look: an opaque page with a shadow, which the pane cuts at rest. */
  .deck-place { position:absolute; inset:0; pointer-events:none; }
  .deck-item { position:absolute; inset:0; pointer-events:auto; isolation:isolate; display:flex; flex-direction:column; overflow:clip; background:var(--surface-1); box-shadow:var(--page-swipe-shadow); }
  .deck-item > :global(.page-swipe-shade) { z-index:2; }
  .review-scroll { flex:1; min-height:0; display:flex; flex-direction:column; overflow-y:auto; }
  .review-scroll:has(:global([data-review-empty])) { container-type:size; }
  /* Behind the item (just over the page's own fill), and cut by the page's edges. */
  .review-character { position:absolute; inset:0; z-index:-1; overflow:clip; pointer-events:none; }
  /* Put the usual card wash over a solid page color so the count cannot show through the card. */
  .review-screen { --page-card-fill:linear-gradient(var(--page-card-wash) 0 0), var(--surface-1); }
  .review-screen--final { width:100%; min-height:0; padding:var(--page-top) 0 0; }
  /* The final screen is a narrower column than a card. */
  .final-column { flex:1; min-height:0; display:flex; flex-direction:column; width:100%; max-width:calc(var(--measure-index) + var(--page-gutter)*2); margin-inline:auto; }
  /* The page starts at the panel's top. Its own line stands there (ReviewTopLine). */
  @media (min-width:721px) {
    .deck-item { border-radius:var(--stage-radius); }
    .review-scroll { margin-top:var(--stage-card-height); }
    .review-character { top:var(--stage-card-height); }
  }
  /* A phone has no room for it. */
  @media (max-width:720px) { .review-character { display:none; } }
</style>
