<script lang="ts">
  /** All claims that wait, on one card. The answers go to GBrain, and one that it does not take comes back with the reason. */
  import type { Snippet } from "svelte";
  import { slide } from "svelte/transition";
  import { createQuery } from "@tanstack/svelte-query";
  import { claimHolder, judgeClaims, type WaitingClaim } from "../lib/memory/memory";
  import type { NavigationReviewClaimsItem } from "../lib/types";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import { reducedMotion } from "../lib/stage/seams";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ResourceState from "./ResourceState.svelte";
  import ReviewTopLine from "./ReviewTopLine.svelte";

  let { item, onSkip, onDone, footer }: {
    item: NavigationReviewClaimsItem;
    onSkip: () => void;
    /** No claim is left. */
    onDone: () => void;
    footer: Snippet;
  } = $props();

  const claims = createQuery(() => queries.claims());
  let judged = $state.raw<ReadonlySet<number>>(new Set());
  let error = $state<unknown>(null);
  const waiting = $derived((claims.data?.claims ?? []).filter(({ id }) => !judged.has(id)));
  const pages = $derived([...new Set(waiting.map(({ page }) => page))]);
  const leaves = { duration: reducedMotion() ? 0 : 160 };

  async function judge(chosen: readonly WaitingClaim[], accepted: boolean): Promise<void> {
    const ids = chosen.map(({ id }) => id);
    judged = new Set([...judged, ...ids]);
    error = null;
    try {
      const body = await judgeClaims(ids, accepted);
      // A read that began before the answer would bring the claims back for a moment.
      await queryClient.cancelQueries({ queryKey: queries.claims().queryKey });
      queryClient.setQueryData(queries.claims().queryKey, (held) => held && { ...held, body });
      if (!body.claims.length) onDone();
    } catch (failure) {
      error = failure;
    } finally {
      judged = new Set([...judged].filter((id) => !ids.includes(id)));
    }
  }
</script>

<ReviewTopLine card={{ item, onSkip, skipDisabled: false }} />
<div class="review-page-head">
  <h1 class="review-ticket-title" data-page-title>{waiting.length ? `${waiting.length} ${waiting.length === 1 ? "claim" : "claims"} from the night` : item.title}</h1>
  <p class="sub">Accept what is right. Your staff then uses it.</p>
</div>
<ResourceState shape="block" loading={claims.isPending} hasData={claims.data !== undefined} error={claims.error} loadingText="Loading claims…">
  {#each pages as page (page)}
    <section out:slide={leaves}>
      <h2>{page}</h2>
      <div class="card">
        {#each waiting.filter((claim) => claim.page === page) as claim (claim.id)}
          <div class="claim" data-claim out:slide={leaves}>
            <div class="words">
              <p>{claim.text.replace(/[.\s]+$/, "")}.</p>
              <small>{claimHolder(claim)}</small>
              {#if claim.problem}<small class="problem" role="alert">This did not work. {claim.problem}</small>{/if}
            </div>
            <div class="judge">
              <Button variant="ghost" aria-label={`Reject: ${claim.text}`} onclick={() => void judge([claim], false)}>Reject</Button>
              <Button variant="secondary" aria-label={`Accept: ${claim.text}`} onclick={() => void judge([claim], true)}>Accept</Button>
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/each}
  {#if error}<ErrorLine {error} />{/if}
  {#if waiting.length}<div class="rest"><Button variant="ghost" onclick={() => void judge(waiting, false)}>Reject the rest</Button></div>{/if}
</ResourceState>
{@render footer()}

<style>
  .sub { margin:var(--page-sub-gap) 0 0; color:var(--tone-secondary); font-size:var(--type-body); }
  section { margin-bottom:var(--space-5); }
  h2 { margin:0 0 var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); }
  .card { border-radius:var(--page-card-radius); background:var(--page-card-fill); box-shadow:var(--page-card-lift); overflow:clip; }
  .claim { position:relative; display:flex; align-items:center; gap:var(--space-5); padding:var(--space-3) var(--page-card-pad); }
  .claim + .claim::before { content:""; position:absolute; top:0; left:var(--page-card-pad); right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); }
  .words { flex:1; min-width:0; }
  p { margin:0; color:var(--tone-primary); font-size:var(--type-body); line-height:1.45; text-wrap:pretty; overflow-wrap:anywhere; }
  small { display:block; margin-top:2px; color:var(--tone-tertiary); font-size:var(--type-small); }
  .problem { color:var(--accent-error); overflow-wrap:anywhere; }
  .judge { flex:none; display:flex; gap:var(--space-1); }
  .rest { display:flex; justify-content:flex-end; padding-bottom:var(--space-5); }
  @media (max-width:720px) {
    .claim { display:block; }
    .judge { justify-content:flex-end; margin-top:var(--space-2); }
    .judge :global(.button) { min-height:40px; padding-inline:var(--space-4); }
  }
</style>
