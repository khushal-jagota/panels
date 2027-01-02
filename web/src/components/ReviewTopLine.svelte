<script lang="ts">
  import { visit } from "../lib/pageMove/visit";
  import { getContext, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import RefreshIcon from "./RefreshIcon.svelte";
  import ReviewCardMenu from "./ReviewCardMenu.svelte";
  import { archiveFailures } from "../lib/managers/archive.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import PageLine from "./pageHeader/PageLine.svelte";
  import PageLinePlace from "./pageHeader/PageLinePlace.svelte";
  import { wideLayout, windowInactive } from "../lib/stage/frame.svelte";
  import { TOP_LINE_GAP_PX, TOP_LINE_PLACE_MIN_WIDTH_PX } from "../lib/stage/config";
  import type { NavigationReviewItem } from "../lib/navigation/contracts";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import { reviewItemHref } from "../lib/review/itemHref";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, type ReviewPassContext, type ReviewPlaceContext } from "../lib/review/pass";

  let { controls: actions, card: given }: {
    controls?: Snippet;
    card?: { item: NavigationReviewItem; onSkip: () => void; skipDisabled: boolean; openDisabled?: boolean; menu?: PageMenuEntry[] };
  } = $props();
  const card = $derived(given?.item ? { ...given, href: reviewItemHref(given.item) } : null);
  const place = getContext<ReviewPlaceContext | undefined>(REVIEW_PLACE_CONTEXT);
  const pass = getContext<ReviewPassContext | undefined>(REVIEW_PASS_CONTEXT);
  const action = $derived(pass?.action() ?? null);
  const refresh = $derived(pass?.refresh() ?? null);
  const ticket = $derived(card?.item.review_item_type === "page" && card.item.owner_kind === "ticket");
  const openLabel = $derived(ticket ? "Open task" : "Open conversation");
  let cleanupNote = $state<string | null>(null);
  let error = $state<unknown>(null);
  const archiveError = $derived(card?.item.review_item_type === "page" && card.item.owner_kind === "manager"
    ? archiveFailures.get(card.item.owner_id) : undefined);

  let width = $state(0);
  let fixedWidth = $state(0);
  let refreshWidth = $state(0);
  let openWidth = $state(0);
  let passWidth = $state(0);
  const available = $derived(width - TOP_LINE_PLACE_MIN_WIDTH_PX - TOP_LINE_GAP_PX - fixedWidth - (card ? refreshWidth : 0));
  const foldOpen = $derived(openWidth > available);
  const foldPass = $derived(passWidth + openWidth > available);
  const line = $derived({ facts: place?.facts() ?? ["Review"], factOwner: place?.owner() ?? null });
  const lead = $derived.by(() => {
    const rows: PageMenuEntry[] = [];
    if (action && foldPass) rows.push({ id: "pass", ...action });
    if (card?.href && foldOpen) {
      const { href } = card;
      rows.push({ id: "open", label: openLabel, disabled: card.openDisabled, run: () => { visit(href); } });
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
        {#if card.item.review_item_type === "page"}<ReviewCardMenu item={card.item} {lead} bind:error bind:cleanupNote />{/if}
      </span>
    </div>
  {:else}
    <div class="fixed" bind:offsetWidth={fixedWidth}>{@render refreshButton()}{@render actions?.()}</div>
  {/if}
{/snippet}
{#if wideLayout.current}
  <PageLine {...line} onCard foldControls={!card} bind:width {controls} />
{:else}
  <div class="review-place" data-review-phone-line class:dimmed={windowInactive.current} bind:clientWidth={width}>
    <PageLinePlace {...line} />
    {@render controls()}
  </div>
{/if}
{#if error ?? archiveError}<ErrorLine error={error ?? archiveError} />{:else if cleanupNote}<p role="status" data-worker-cleanup-result>{cleanupNote}</p>{/if}

<style>
  .review-actions, .fixed, .optional, .refresh { display:flex; align-items:center; flex:none; }
  .fixed { gap:var(--space-1); }
  .refresh:has(:global(button)) { padding-right:var(--space-1); }
  .optional { padding-right:var(--space-1); }
  .folded { position:absolute; visibility:hidden; }
  .fixed :global([data-work-move]) { display:none; }
  .review-place { display:flex; align-items:center; gap:var(--space-3); height:var(--page-band-height); }
  .review-place > :global(:last-child) { margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
  .review-place.review-place.dimmed :global(*) { color:var(--tone-faint); }
  p { color:var(--tone-tertiary); font-size:var(--type-small); }
  @media (max-width:720px) {
    .review-actions { --button-pad-x:var(--space-1); }
  }
</style>
