<script lang="ts">
  /** A Review card beside the Stage's top line, which draws the card's buttons outside the card. */
  import { untrack } from "svelte";
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import ReviewPersonCard from "../../src/components/ReviewPersonCard.svelte";
  import ReviewTicketCard from "../../src/components/ReviewTicketCard.svelte";
  import StageTopLine from "../../src/components/stage/StageTopLine.svelte";
  import type { NavigationReviewPageItem } from "../../src/lib/navigation/contracts";

  let { first }: { first: NavigationReviewPageItem } = $props();
  let item = $state.raw<NavigationReviewPageItem | null>(untrack(() => first));
  let leaving = $state(false);
  const shown = $derived(item);
  // A sent reply finishes its card inside an effect.
  $effect(() => { if (leaving) item = null; });
  export function finish(): void { leaving = true; }
  let part = $state<string | undefined>("first");
  export function writeRecap(recap: string): void { if (item) item = { ...item, recap }; }
  export function showPart(id: string | undefined): void { part = id; }
  const noop = () => {};
</script>

<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
  {#if !shown}
    <p data-final>Nothing to review</p>
  {:else if shown.owner_kind === "ticket"}
    <ReviewTicketCard item={shown} onSkip={noop} {part}>Card</ReviewTicketCard>
  {:else}
    <ReviewPersonCard item={shown} onSkip={noop} {part}>Card</ReviewPersonCard>
  {/if}
  <StageTopLine />
</QueryClientProvider>
