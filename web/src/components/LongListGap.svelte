<script lang="ts">
  /** The place of the rows that are not here yet: grey rows, or a way to try again. */
  import Button from "./Button.svelte";
  let { rows, rowHeight, failed = false, onretry }: {
    rows: number; rowHeight: number; failed?: boolean; onretry?: () => void;
  } = $props();
</script>

{#if rows > 0}
  <div class="long-list-gap" class:failed data-long-list-gap style:height={`${rows * rowHeight}px`} style:--long-list-row={`${rowHeight}px`}>
    {#if failed && onretry}
      <div class="retry" role="alert"><span>These rows could not load.</span> <Button variant="ghost" onclick={onretry}>Try again</Button></div>
    {/if}
  </div>
{/if}

<style>
  .long-list-gap { flex:none; overflow-anchor:none;
    background:linear-gradient(to bottom, transparent calc(50% - 4px), var(--skeleton-line) 0 calc(50% + 5px), transparent 0) var(--space-3) 0 / 56% var(--long-list-row) repeat-y; }
  .failed { background-image:none; }
  .retry { position:sticky; top:40%; display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:var(--space-1); min-height:var(--long-list-row);
    color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
