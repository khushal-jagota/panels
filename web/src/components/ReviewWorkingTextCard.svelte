<script lang="ts">
  /** The first text on how the person wants The Boss and all Managers to work with them. Nobody gets it before their yes. */
  import type { Snippet } from "svelte";
  import { createQuery } from "../lib/createQuery";
  import type { WorkingTextChange } from "../../../server/memory/contracts";
  import { changeWorkingText } from "../lib/memory/memory";
  import type { NavigationReviewWorkingTextItem } from "../lib/types";
  import { queries } from "../lib/queryCatalogue";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ResourceState from "./ResourceState.svelte";
  import ReviewTopLine from "./ReviewTopLine.svelte";
  import PackageText from "./packages/PackageText.svelte";

  let { item, onSkip, onDone, footer }: {
    item: NavigationReviewWorkingTextItem;
    onSkip: () => void;
    onDone: () => void;
    footer: Snippet;
  } = $props();

  const query = createQuery(() => queries.workingText());
  const waiting = $derived(query.data?.waiting);
  /** The words that the person changes now. */
  let words = $state<string | null>(null);
  let busy = $state(false);
  let error = $state<unknown>(null);

  async function yes(): Promise<void> {
    if (!waiting) return;
    const changed = words?.trim();
    const body: WorkingTextChange = changed && changed !== waiting.text ? { text: changed, replaces: query.data!.text } : { use: waiting };
    busy = true;
    error = null;
    try {
      await changeWorkingText(body);
      onDone();
    } catch (failure) {
      error = failure;
      await query.refetch();
    } finally {
      busy = false;
    }
  }
  const focus = (field: HTMLTextAreaElement) => { field.focus(); };
</script>

<ReviewTopLine card={{ item, onSkip, skipDisabled: busy }} />
<div class="review-page-head">
  <h1 class="review-ticket-title" data-page-title>{item.title}</h1>
  <p class="sub">With your yes, The Boss and all Managers follow this text, which your staff wrote from your words.</p>
</div>
<ResourceState shape="block" loading={query.isPending} hasData={query.data !== undefined} error={query.error} loadingText="Loading the text…">
  {#if words !== null}
    <textarea class="card" aria-label={item.title} maxlength="5000" disabled={busy} bind:value={words} use:focus></textarea>
  {:else if waiting}
    <div class="card" data-working-text-card><PackageText text={waiting.text} /></div>
  {/if}
  {#if error}<ErrorLine {error} />{/if}
  {#if waiting}
    <div class="answers" data-deck-still>
      {#if words === null}
        <Button variant="ghost" disabled={busy} onclick={() => { words = waiting.text; }}>Change it</Button>
        <Button variant="primary" disabled={busy} onclick={() => void yes()}>Yes</Button>
      {:else}
        <Button variant="ghost" disabled={busy} onclick={() => { words = null; }}>Cancel</Button>
        <Button variant="primary" disabled={busy || !words.trim()} onclick={() => void yes()}>Use my text</Button>
      {/if}
    </div>
  {/if}
</ResourceState>
{@render footer()}

<style>
  .sub { margin:var(--page-sub-gap) 0 0; color:var(--tone-secondary); font-size:var(--type-body); }
  .card { display:block; width:100%; box-sizing:border-box; padding:var(--space-4) var(--page-card-pad); border:0; border-radius:var(--page-card-radius); background:var(--page-card-fill); box-shadow:var(--page-card-lift); color:var(--tone-primary); font:inherit; font-size:var(--type-body); line-height:1.5; overflow-wrap:anywhere; }
  textarea.card { min-height:8em; field-sizing:content; resize:none; }
  .card :global(.stage-text) { min-height:0; padding:0; }
  .answers { display:flex; justify-content:flex-end; gap:var(--space-1); margin:var(--space-3) 0 var(--space-5); }
  @media (max-width:720px) {
    .answers :global(.button) { min-height:40px; padding-inline:var(--space-4); }
  }
</style>
