<script lang="ts">
  import { createQuery } from '../lib/createQuery';
  import ReviewStaffMessage from './ReviewStaffMessage.svelte';
  import ReviewPage from './reviewPage/ReviewPage.svelte';
  import ErrorLine from './ErrorLine.svelte';
  import Button from './Button.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  import { shortcutAttributes } from '../lib/keyboard/shortcuts';
  import KeyMark from './keyboard/KeyMark.svelte';
  import type { ReviewPassAction } from '../lib/review/pass';
  import { reviewFinalStatus } from '../lib/review/return';
  import type { ReviewSummary } from '../lib/navigation/contracts';
  import { workspaceAddress } from '../lib/workspaceAddress';
  import type { WebReviewCard } from '../lib/review/queue';
  import { queries } from '../lib/queryCatalogue';
  import { finalPageShown } from '../lib/reviewPage/shown.svelte';
  import { wideLayout } from '../lib/stage/frame.svelte';

  let { message, element = $bindable(null), summary, pending = false, runningWorkerCount, returnError = null, reviewNew, reviewSkipped, cards, onOpenCard, onReviewStaff, messageBusy = $bindable(false) }: {
    message?: import("svelte").Snippet;
    element?: HTMLElement | null;
    summary: ReviewSummary | null;
    pending?: boolean;
    runningWorkerCount: number | null;
    returnError?: unknown;
    reviewNew: ReviewPassAction | null;
    reviewSkipped: ReviewPassAction | null;
    cards: readonly WebReviewCard[];
    onOpenCard: (key: string) => void;
    onReviewStaff: (id: string) => void;
    messageBusy?: boolean;
  } = $props();
  const blank = $derived(pending && !summary);
  const status = $derived(blank ? ['\u00a0','\u00a0'] as const : reviewFinalStatus(summary));
  const count = $derived(summary ? summary.new + summary.skipped : null);

  const saved = createQuery(() => ({ ...queries.reviewFinalPage(), enabled: wideLayout.current }));
  const bossPage = $derived.by(() => {
    const page = wideLayout.current ? saved.data?.page : null;
    return page && page.file !== finalPageShown.failed?.file ? page : null;
  });
  // Without this, the standard page shows for a moment before the page of The Boss.
  const waits = $derived(wideLayout.current && saved.isPending && saved.fetchStatus === 'fetching');
</script>

<svelte:window onresize={() => { if (finalPageShown.failed?.fits === false) finalPageShown.failed = null; }} />
<ReviewTopLine>
  {#snippet controls()}{#if bossPage}<Button variant="ghost" data-review-page-switch onclick={() => { finalPageShown.standard = !finalPageShown.standard; }}>{finalPageShown.standard ? 'The Boss’s page' : 'Standard page'}</Button>{/if}<Button variant="ghost" href={workspaceAddress({kind:'chief'})}>Open the Boss</Button>{/snippet}
</ReviewTopLine>
{#if bossPage && !finalPageShown.standard && summary}
  <ReviewPage page={bossPage} {summary} working={runningWorkerCount} {cards} {returnError} {reviewNew} {reviewSkipped} {onOpenCard} {onReviewStaff}
    onBusy={value => messageBusy = value} onstop={(why, fits) => { finalPageShown.failed = { file: bossPage.file, why, fits }; }} />
{:else if !waits}
<div bind:this={element} class="review-final" data-review-empty data-review-page-state={finalPageShown.failed?.why} data-review-final-count={blank ? 'pending' : count ?? 'unknown'}>
  <div class="review-final-hero">
    <div class="column">
      <h2 data-review-final-status role="status"><span class="lead">{status[0]}</span> <span class="detail">{status[1]}</span></h2>
      {#if count !== null && count > 0}
        <div class="review-final-return">
          {#if reviewNew}
            <Button variant="primary" class="review-final-return-button" data-review-return="new"
              {...shortcutAttributes(reviewNew.shortcut, reviewNew.label)} disabled={reviewNew.disabled} onclick={reviewNew.run}>{reviewNew.label}<KeyMark glyph="↩" /></Button>
          {/if}
          {#if reviewSkipped}
            <Button variant="secondary" class="review-final-return-button" data-review-return="skipped"
              {...shortcutAttributes(reviewSkipped.shortcut, reviewSkipped.label)} disabled={reviewSkipped.disabled} onclick={reviewSkipped.run}>{reviewSkipped.label}{#if !reviewNew}<KeyMark glyph="↩" />{/if}</Button>
          {/if}
        </div>
      {/if}
      {#if returnError}<div class="review-final-error"><ErrorLine error={returnError} /></div>{/if}
    </div>
  </div>
  <div class="review-final-dock column">
    {#if runningWorkerCount !== null && runningWorkerCount > 0}
      <p class="review-final-working">{runningWorkerCount} staff working</p>
    {/if}
    {#if message}{@render message()}{:else}<ReviewStaffMessage onBusy={value => messageBusy = value} />{/if}
  </div>
</div>
{/if}

<style>
  .column { width:100%; padding-inline:var(--page-gutter); }
  .review-final { flex:1; min-height:0; display:flex; flex-direction:column; width:100%; }
  .review-final-hero { flex:1; min-height:0; display:flex; flex-direction:column; overflow-y:auto; scrollbar-width:none; }
  /* This space shrinks when a long message takes the room, so that the return buttons stay whole. */
  .review-final-hero::before { content:""; flex:0 1 max(var(--space-7), calc(30cqh - var(--page-top) - var(--page-band-height))); }
  @media (min-width:721px) { .review-final-hero::before { flex-basis:max(var(--space-7), calc(30cqh - var(--page-top))); } }
  .review-final-hero .column { flex:none; padding-bottom:var(--space-4); }
  h2 { margin:0; font-size:var(--type-review-hero); line-height:1.1; letter-spacing:var(--tracking-review-hero); font-variant-numeric:tabular-nums; }
  h2 span { display:block; }
  .lead { color:var(--tone-strong); font-weight:700; }
  .detail { color:var(--tone-tertiary); font-weight:600; }
  .review-final-return { margin-top:var(--space-5); display:flex; flex-wrap:wrap; gap:var(--space-3); }
  .review-final-return :global(.review-final-return-button) { height:var(--button-main-height); padding-inline:calc(var(--space-3) * 1.5); }
  .review-final-error { margin-top:var(--space-3); }
  .review-final-dock { flex:none; padding-bottom:var(--space-5); }
  .review-final-working { margin:0 0 var(--space-3); color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); font-variant-numeric:tabular-nums; }
  @container (max-width:720px) {
    .column { padding-inline:var(--space-4); }
  }
  @container (max-height:480px) {
    h2 { font-size:var(--type-review-hero-compact); }
  }
  @container (max-width:600px) {
    h2 { font-size:var(--type-review-hero-compact); }
    .review-final-dock { padding-bottom:var(--space-3); }
  }
</style>
