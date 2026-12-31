<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { shownTopLine, wideLayout } from "../lib/stage/frame.svelte";
  import { deckItemIn, deckItemOut, type Deck } from "../lib/review/deckMotion";

  let { deck, view, final = false, character, children }: {
    deck: Deck;
    view: string;
    final?: boolean;
    character: Snippet;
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

{#snippet screen(content: Snippet)}
  <div class="review-screen" class:review-screen--final={final}>
    {#if final}<div class="final-column">{@render content()}</div>{:else}{@render content()}{/if}
  </div>
{/snippet}

<!-- The item arrives, and its place leaves, so an item that leaves halfway adds the two moves up. -->
{#if wideLayout.current}
  {#key key}
    <div class="deck-place" data-deck-place>
      <div class="deck-item" data-deck-item in:deckItemIn={{ deck }} out:deckItemOut={{ deck }}>
        <div class="review-character" aria-hidden="true">{@render character()}</div>
        <div class="review-scroll" data-deck-scroll data-page-scroll>{@render screen(children)}</div>
      </div>
    </div>
  {/key}
{:else}
  <!-- The phone's actions scroll with the card but keep still while it arrives, so they stand beside it. -->
  {#key key}
    <!-- While this page is first drawn, the top line is still the last card's, whose data is gone. -->
    {@const last = untrack(shownTopLine)}
    <div class="deck-place" data-deck-place>
      <div class="review-scroll" data-deck-scroll data-page-scroll>
        <div class="deck-content" class:deck-content--final={final}>
          <div class="deck-item" data-deck-item in:deckItemIn={{ deck }} out:deckItemOut={{ deck }}>{@render screen(children)}</div>
          <div class="deck-actions" data-review-phone-line>{#if shownTopLine() !== last}{@render screen(shownTopLine()!)}{/if}</div>
        </div>
      </div>
    </div>
  {/key}
{/if}

<style>
  .deck-place { position:absolute; inset:0; pointer-events:none; }
  .deck-item { pointer-events:auto; isolation:isolate; display:flex; flex-direction:column; overflow:clip; background:var(--surface-1); box-shadow:var(--page-swipe-shadow); }
  .deck-item > :global(.page-swipe-shade) { z-index:2; }
  .review-scroll { flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden auto; }
  .review-scroll:has(:global([data-review-empty])) { container-type:size; }
  .review-character { position:absolute; inset:0; z-index:-1; overflow:clip; pointer-events:none; }
  /* An opaque card: the count must not show through it. */
  .review-screen { --page-card-fill:linear-gradient(var(--page-card-wash) 0 0), var(--surface-1); }
  .review-screen--final { width:100%; min-height:0; padding:var(--page-top) 0 0; }
  .final-column { flex:1; min-height:0; display:flex; flex-direction:column; width:100%; max-width:calc(var(--measure-index) + var(--page-gutter)*2); margin-inline:auto; }
  @media (min-width:721px) {
    .deck-item { position:absolute; inset:0; border-radius:var(--stage-radius); }
    .review-scroll { margin-top:var(--stage-card-height); }
    .review-character { top:var(--stage-card-height); }
  }
  @media (max-width:720px) {
    .review-scroll { position:absolute; inset:0; pointer-events:auto; }
    .deck-content { position:relative; flex:1 0 auto; display:flex; flex-direction:column; overflow:clip; }
    .deck-content--final { flex:1; min-height:0; }
    .review-screen--final :global(.review-place) { padding-left:var(--page-gutter); }
    .review-screen--final :global(.phone-line) { padding-right:var(--page-gutter); }
    .deck-item { position:relative; flex:1; min-height:0; }
    .deck-actions { position:absolute; z-index:1; top:0; left:0; right:0; pointer-events:none; }
    .deck-place:not(:global([data-deck-swiped])) .deck-item:global([data-deck-leaving]) + .deck-actions { visibility:hidden; }
  }
</style>
