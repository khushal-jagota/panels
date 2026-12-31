<script lang="ts">
  /** Keeps the queue of Review, and the cards that Review can open on, before the press. */
  import { createQueries } from "@tanstack/svelte-query";
  import { createQuery } from "../lib/createQuery";
  import { untrack } from "svelte";
  import { readNow } from "../lib/resourceVersions/refresh";
  import { queries } from "../lib/queryCatalogue";
  import { reviewOutbox } from "../lib/review/outbox.svelte";
  import { cardReads } from "../lib/review/prepare";
  import { projectWebReviewQueue } from "../lib/review/queue";
  import { memoryCards } from "../lib/review/memoryCards";
  import { reviewPlaceLeft } from "../lib/review/returnPlace";
  import { wideLayout } from "../lib/stage/frame.svelte";

  /** The count of the sidebar, which moves before the change check ends. */
  let { count }: { count: number | null } = $props();

  let counted = untrack(() => count);
  $effect(() => {
    if (count === null || count === counted) return;
    counted = count;
    readNow(queries.reviewQueue().queryKey);
  });

  // Review needs the saved page choice before it can draw the correct summary.
  createQuery(() => ({ ...queries.reviewFinalPage(), enabled: wideLayout.current }));
  const queue = createQuery(() => queries.reviewQueue());
  const cards = $derived(projectWebReviewQueue(queue.data, reviewOutbox(queue.data?.scope ?? null)).cards);
  const reads = $derived.by(() => {
    const first = cards.find((card) => !card.skipped);
    const left = cards.find((card) => card.key === $reviewPlaceLeft?.card?.key);
    return [...new Set([first, left])].flatMap((card) => card ? [cardReads(card.item)] : []);
  });
  createQueries(() => ({ queries: reads.flatMap(({ proposals }) => proposals) }));
  createQueries(() => ({ queries: reads.flatMap(({ messages }) => messages) }));
  createQueries(() => ({ queries: reads.flatMap(({ questions }) => questions) }));
  createQueries(() => ({ queries: reads.flatMap(({ claims }) => claims) }));
  createQueries(() => ({ queries: reads.flatMap(({ workingText }) => workingText) }));
  $effect(() => memoryCards.set([queue.data?.working_text, queue.data?.claims].filter(Boolean).length));
</script>
