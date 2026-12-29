<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import RefreshIcon from "./RefreshIcon.svelte";
  import ReviewCardMenu from "./ReviewCardMenu.svelte";
  import { archiveFailures } from "../lib/managers/archive.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import PageLine from "./pageHeader/PageLine.svelte";
  import PageLinePlace from "./pageHeader/PageLinePlace.svelte";
  import { liftTopLine, wideLayout } from "../lib/stage/frame.svelte";
  import { TOP_LINE_GAP_PX, TOP_LINE_PLACE_MIN_WIDTH_PX } from "../lib/stage/config";
  import type { NavigationReviewItem } from "../lib/navigation/contracts";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import { reviewItemHref } from "../lib/review/itemHref";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, type ReviewPassContext, type ReviewPlaceContext } from "../lib/review/pass";

  let { controls: actions, card: given }: {
    controls?: Snippet;
    card?: { item: NavigationReviewItem; onSkip: () => void; skipDisabled: boolean; openDisabled?: boolean; menu?: PageMenuEntry[] };
  } = $props();
  // The Stage draws the buttons outside the card, so they can read the card after its item is gone.
  const card = $derived(given?.item ? { ...given, href: reviewItemHref(given.item) } : null);
  const place = getContext<ReviewPlaceContext | undefined>(REVIEW_PLACE_CONTEXT);
  // Read Review's context here, before the Stage renders the line outside Review.
  const pass = getContext<ReviewPassContext | undefined>(REVIEW_PASS_CONTEXT);
  const action = $derived(pass?.action() ?? null);
  const sort = $derived(pass?.reorganize() ?? null);
  const refresh = $derived(pass?.refresh() ?? null);
  const ticket = $derived(card?.item.review_item_type === "page" && card.item.owner_kind === "ticket");
  const openLabel = $derived(ticket ? "Open task" : "Open conversation");
  let cleanupNote = $state<string | null>(null);
  let error = $state<unknown>(null);
  const archiveError = $derived(card?.item.review_item_type === "page" && card.item.owner_kind === "manager"
    ? archiveFailures.get(card.item.owner_id) : undefined);

  // PageLine lifts them in the wide layout.
  $effect(() => {
    if (!wideLayout.current) return liftTopLine(phoneLine);
  });

  let lineWidth = $state(0);
  let placeWidth = $state(0);
  const width = $derived(wideLayout.current ? lineWidth : placeWidth);
  let fixedWidth = $state(0);
  let refreshWidth = $state(0);
  let openWidth = $state(0);
  let passWidth = $state(0);
  const available = $derived(width - TOP_LINE_PLACE_MIN_WIDTH_PX - TOP_LINE_GAP_PX - fixedWidth - (card ? refreshWidth : 0));
  const foldOpen = $derived(openWidth > available);
  const foldPass = $derived(passWidth + openWidth > available);
  const actionsWidth = $derived(card ? fixedWidth + refreshWidth + (foldOpen ? 0 : openWidth) + (action && !foldPass ? passWidth : 0) : fixedWidth);
  const line = $derived({ facts: place?.facts() ?? ["Review"], factOwner: place?.owner() ?? null });
  const lead = $derived.by(() => {
    const rows: PageMenuEntry[] = [];
    if (action && foldPass) rows.push({ id: "pass", ...action });
    if (card?.href && foldOpen) {
      const { href } = card;
      rows.push({ id: "open", label: openLabel, disabled: card.openDisabled, run: () => { location.hash = href; } });
    }
    rows.push(...card?.menu ?? []);
    return rows;
  });
</script>

{#snippet refreshButton()}
  {#if refresh}
    <Button data-review-refresh aria-busy={refresh.busy} disabled={refresh.disabled} onclick={refresh.run}><RefreshIcon spinning={refresh.busy} />Refresh</Button>
  {/if}
{/snippet}
{#snippet controls()}
  {#if card}
    <div class="review-actions" data-review-top-decisions>
      <span class="refresh" bind:offsetWidth={refreshWidth}>{@render refreshButton()}</span>
      {#if action}
        <span class="optional" class:folded={foldPass} bind:offsetWidth={passWidth}>
          <Button variant="ghost" data-review-pass {...shortcutAttributes(action.shortcut, action.label)} aria-label={action.label} disabled={action.disabled} onclick={action.run}>{wideLayout.current ? action.label : action.phoneLabel ?? action.label}</Button>
        </span>
      {/if}
      {#if card.href}<span class="optional" class:folded={foldOpen} bind:offsetWidth={openWidth}>
        <Button variant="ghost" data-open-ticket={ticket || undefined} data-open-conversation={!ticket || undefined}
          {...shortcutAttributes("openTicket")} href={card.href} aria-disabled={card.openDisabled} aria-label={openLabel}
          onclick={(event: MouseEvent) => { if (card?.openDisabled) event.preventDefault(); }}>{wideLayout.current ? openLabel : "Open"}</Button>
      </span>{/if}
      <span class="fixed" bind:offsetWidth={fixedWidth}>
        <Button variant="ghost" data-skip {...shortcutAttributes("skip")} disabled={card.skipDisabled} onclick={card.onSkip}>Skip</Button>
        {#if card.item.review_item_type !== "claims"}<ReviewCardMenu item={card.item} {lead} bind:error bind:cleanupNote />{/if}
      </span>
    </div>
  {:else}
    <div class="fixed" bind:offsetWidth={fixedWidth}>{@render refreshButton()}{@render actions?.()}</div>
  {/if}
{/snippet}
{#snippet phoneLine()}<div class="phone-line">{@render controls()}</div>{/snippet}

<div class="review-place" style:--review-actions-width={`${actionsWidth}px`} bind:clientWidth={placeWidth}>
  <div class="owner" data-review-place><PageLinePlace {...line} /></div>
</div>
{#if wideLayout.current}<PageLine {...line} placeOnPage foldControls={!card} bind:width={lineWidth} {controls} />{/if}
{#if sort}
  <div class="queue-sort" class:summary={!card}>
    <Button disabled={sort.state === "running"} aria-busy={sort.state === "running"} onclick={sort.run}>Reorganize queue</Button>
    <span role="status" class:failed={sort.state === "failed" || sort.state === "unknown"}>
      {#if sort.state === "running"}Reorganizing…{:else if sort.state === "done"}Queue updated{:else if sort.state === "failed"}Sort failed{:else if sort.state === "unknown"}Order unconfirmed{/if}
    </span>
  </div>
{/if}
{#if error ?? archiveError}<ErrorLine error={error ?? archiveError} />{:else if cleanupNote}<p role="status" data-worker-cleanup-result>{cleanupNote}</p>{/if}

<style>
  .queue-sort { display:flex; align-items:center; gap:var(--space-3); margin-bottom:var(--space-3); color:var(--tone-secondary); font-size:var(--type-small); }
  .queue-sort.summary { padding-inline:var(--page-gutter); }
  .queue-sort .failed { color:var(--accent-error); }
  .review-actions, .fixed, .optional, .refresh { display:flex; align-items:center; flex:none; }
  .fixed { gap:var(--space-1); }
  .refresh:has(:global(button)) { padding-right:var(--space-1); }
  .optional { padding-right:var(--space-1); }
  .folded { position:absolute; visibility:hidden; }
  .fixed :global([data-work-move]) { display:none; }
  .review-place { display:flex; align-items:center; height:var(--page-band-height); padding-right:calc(var(--review-actions-width) + var(--space-3)); }
  .owner { min-width:0; line-height:var(--page-control-height); }
  .phone-line { display:flex; align-items:center; justify-content:flex-end; height:var(--page-band-height); margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
  .phone-line > :global(*) { pointer-events:auto; }
  @media (min-width:721px) {
    .review-place { position:absolute; z-index:1; top:0; left:0; right:0; height:var(--stage-card-height);
      padding:0 calc(var(--stage-line-pad-end) + var(--review-actions-width) + var(--space-3)) 0 var(--stage-line-pad-start); background:var(--surface-1); transition:padding-left var(--timing-move-duration) var(--timing-ease); }
    .review-place::after { content:""; position:absolute; left:0; right:0; top:100%; height:var(--stage-line-fade); background:linear-gradient(to bottom, var(--surface-1), transparent); pointer-events:none; }
    :global(.board-workspace-shell--rail-hidden) .review-place { padding-left:calc(var(--stage-chip-width) + var(--space-3)); }
  }
  :global(:root[data-window-inactive]) .review-place :global(*) { color:var(--tone-faint); }
  p { color:var(--tone-tertiary); font-size:var(--type-small); }
  @media (prefers-reduced-motion: reduce) { .review-place { transition:none; } }
  @media (max-width:720px) {
    .review-actions { --button-pad-x:var(--space-1); }
  }
</style>
