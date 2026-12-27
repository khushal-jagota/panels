<script lang="ts">
  /** A Review card beside the Stage's top line, which draws the card's buttons outside the card. */
  import { untrack } from "svelte";
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import ReviewAskCard from "../../src/components/ReviewAskCard.svelte";
  import ReviewMessagesCard from "../../src/components/ReviewMessagesCard.svelte";
  import ReviewTicketCard from "../../src/components/ReviewTicketCard.svelte";
  import StageTopLine from "../../src/components/stage/StageTopLine.svelte";
  import type { NavigationReviewItem } from "../../src/lib/navigation/contracts";

  let { first }: { first: NavigationReviewItem } = $props();
  let item = $state.raw<NavigationReviewItem | null>(untrack(() => first));
  let leaving = $state(false);
  const shown = $derived(item);
  // A sent reply finishes its card inside an effect.
  $effect(() => { if (leaving) item = null; });
  export function finish(): void { leaving = true; }
  const noop = () => {};
</script>

<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
  {#if !shown}
    <p data-final>Nothing to review</p>
  {:else if shown.review_item_type === "ticket"}
    {@const ticket = shown}
    <ReviewTicketCard item={ticket} onSkip={noop}>Card</ReviewTicketCard>
  {:else if shown.review_item_type === "message"}
    {@const message = shown}
    <ReviewMessagesCard item={message} onSkip={noop}>Card</ReviewMessagesCard>
  {:else}
    {@const ask = shown}
    <ReviewAskCard item={ask} onSkip={noop} onResolved={noop} />
  {/if}
  <StageTopLine />
</QueryClientProvider>
