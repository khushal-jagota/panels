<script lang="ts">
  /** Review's top line: the shown card's owner on the left, its actions on the right.
   * In the wide layout the owner stands on the card's own page and moves with it (ReviewDeck). The
   * actions stand on the Stage's line and keep still, so the next press can follow at once.
   * Skip and the menu keep their places even when the pass or Open has to fold. */
  import { getContext, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ReviewCardMenu from "./ReviewCardMenu.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import PageLine from "./pageHeader/PageLine.svelte";
  import PageLinePlace from "./pageHeader/PageLinePlace.svelte";
  import { wideLayout } from "../lib/stage/frame.svelte";
  import { TOP_LINE_GAP_PX, TOP_LINE_PLACE_MIN_WIDTH_PX } from "../lib/stage/config";
  import type { NavigationReviewItem } from "../lib/navigation/contracts";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, type ReviewPassContext, type ReviewPlaceContext } from "../lib/review/pass";

  let { controls: actions, card }: {
    controls?: Snippet;
    card?: { item: NavigationReviewItem; href: string; onSkip: () => void; skipDisabled: boolean; openDisabled?: boolean };
  } = $props();
  const place = getContext<ReviewPlaceContext | undefined>(REVIEW_PLACE_CONTEXT);
  // Read Review's context here, before the Stage renders the line outside Review.
  const pass = getContext<ReviewPassContext | undefined>(REVIEW_PASS_CONTEXT);
  const action = $derived(pass?.action() ?? null);
  const ticket = $derived(card?.item.review_item_type === "ticket");
  const openLabel = $derived(ticket ? "Open ticket" : "Open conversation");
  let cleanupNote = $state<string | null>(null);
  let error = $state<unknown>(null);

  // Measure the actual labels, including their gaps, even while folded.
  let width = $state(0);
  let fixedWidth = $state(0);
  let openWidth = $state(0);
  let passWidth = $state(0);
  const available = $derived(width - TOP_LINE_PLACE_MIN_WIDTH_PX - TOP_LINE_GAP_PX - fixedWidth);
  const foldOpen = $derived(openWidth > available);
  const foldPass = $derived(passWidth + openWidth > available);
  const actionsWidth = $derived(card ? fixedWidth + (foldOpen ? 0 : openWidth) + (action && !foldPass ? passWidth : 0) : fixedWidth);
  const line = $derived({ facts: place?.facts() ?? ["Review"], factOwner: place?.owner() ?? null });
  const lead = $derived.by(() => {
    const rows: PageMenuEntry[] = [];
    if (action && foldPass) rows.push({ id: "pass", ...action });
    if (card && foldOpen) {
      const href = card.href;
      rows.push({ id: "open", label: openLabel, disabled: card.openDisabled, run: () => { location.hash = href; } });
    }
    return rows;
  });
</script>

{#if wideLayout.current}
  <div class="review-place" style:--review-actions-width={`${actionsWidth}px`}><div class="owner" data-review-place><PageLinePlace {...line} /></div></div>
{/if}
<PageLine {...line} placeOnPage={wideLayout.current} foldControls={!card} bind:width>
  {#snippet controls()}
    {#if card}
      <div class="review-actions" data-review-top-decisions>
        {#if action}
          <span class="optional" class:folded={foldPass} bind:offsetWidth={passWidth}>
            <Button variant="ghost" data-review-pass {...shortcutAttributes(action.shortcut, action.label)} aria-label={action.label} disabled={action.disabled} onclick={action.run}>{wideLayout.current ? action.label : action.phoneLabel ?? action.label}</Button>
          </span>
        {/if}
        <span class="optional" class:folded={foldOpen} bind:offsetWidth={openWidth}>
          <Button variant="ghost" data-open-ticket={ticket || undefined} data-open-conversation={!ticket || undefined}
            {...shortcutAttributes("openTicket")} href={card.href} aria-disabled={card.openDisabled} aria-label={openLabel}
            onclick={(event: MouseEvent) => { if (card?.openDisabled) event.preventDefault(); }}>{wideLayout.current ? openLabel : "Open"}</Button>
        </span>
        <span class="fixed" bind:offsetWidth={fixedWidth}>
          <Button variant="ghost" data-skip {...shortcutAttributes("skip")} disabled={card.skipDisabled} onclick={card.onSkip}>Skip</Button>
          <ReviewCardMenu item={card.item} {lead} bind:error bind:cleanupNote />
        </span>
      </div>
    {:else}
      <div class="fixed" bind:offsetWidth={fixedWidth}>{@render actions?.()}</div>
    {/if}
  {/snippet}
</PageLine>
{#if error}<ErrorLine {error} />{:else if cleanupNote}<p role="status" data-worker-cleanup-result>{cleanupNote}</p>{/if}

<style>
  .review-actions, .fixed, .optional { display:flex; align-items:center; flex:none; }
  .fixed { gap:var(--space-1); }
  .optional { padding-right:var(--space-1); }
  .folded { position:absolute; visibility:hidden; }
  /* Move machine in the menu still opens the move's current status. */
  .fixed :global([data-work-move]) { display:none; }
  /* At the top of the page (ReviewDeck), outside its scroll. It looks as the Stage's line, which is
     clear over Review. */
  .review-place { position:absolute; z-index:1; top:0; left:0; right:0; height:var(--stage-card-height); display:flex; align-items:center;
    padding:0 calc(var(--stage-line-pad-end) + var(--review-actions-width) + var(--space-3)) 0 var(--stage-line-pad-start); background:var(--surface-1); transition:padding-left var(--timing-move-duration) var(--timing-ease); }
  .review-place::after { content:""; position:absolute; left:0; right:0; top:100%; height:var(--stage-line-fade); background:linear-gradient(to bottom, var(--surface-1), transparent); pointer-events:none; }
  .owner { min-width:0; line-height:var(--page-control-height); }
  :global(.board-workspace-shell--rail-hidden) .review-place { padding-left:calc(var(--stage-chip-width) + var(--space-3)); }
  :global(:root[data-window-inactive]) .review-place :global(*) { color:var(--tone-faint); }
  p { color:var(--tone-tertiary); font-size:var(--type-small); }
  @media (prefers-reduced-motion: reduce) { .review-place { transition:none; } }
  @media (max-width:720px) {
    .review-actions { --button-pad-x:var(--space-1); }
  }
</style>
