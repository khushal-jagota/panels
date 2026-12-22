<script lang="ts">
  import type { Snippet } from "svelte";

  /* A titled group of rows on one card. `lead` is its owner's avatar, `aside` a quiet word after
     the title. `first` closes the gap under the page title. `rows` false leaves the card out,
     for a section that holds a block with its own surface, such as a Markdown well. */
  let { title, lead, aside, action, note, first = false, rows = true, children }: {
    title?: string;
    lead?: Snippet;
    aside?: Snippet;
    action?: Snippet;
    note?: string;
    first?: boolean;
    rows?: boolean;
    children: Snippet;
  } = $props();
</script>

<section class="settings-section" class:settings-section--first={first}>
  {#if title || lead || action}
    <div class="settings-section-head" class:settings-section-head--lead={lead}><h2>{@render lead?.()}{title ?? ""}{#if aside}<small>{@render aside()}</small>{/if}</h2>{@render action?.()}</div>
  {/if}
  {#if note}<p class="settings-section-note">{note}</p>{/if}
  <div class:settings-list={rows}>{@render children()}</div>
</section>

<style>
  .settings-section { margin-top:var(--page-block-gap); }
  .settings-section--first { margin-top:0; }
  .settings-section-head { display:flex; align-items:center; justify-content:space-between; gap:var(--space-4); min-height:var(--button-height); margin-bottom:var(--space-1); }
  .settings-section-head--lead { margin-bottom:var(--space-2); }
  .settings-section-head > :global(.button) { margin-right:calc(var(--page-card-pad) - var(--button-pad-x)); }
  .settings-section-head h2 { margin:0; min-width:0; font-size:var(--type-page-section); font-weight:var(--weight-page-section); color:var(--tone-primary); }
  .settings-section-head--lead h2 { display:flex; align-items:center; gap:var(--space-2); }
  .settings-section-head small { margin-left:var(--space-2); font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); }
  .settings-section-note { margin:0 0 var(--space-3); font-size:var(--type-small); color:var(--tone-tertiary); }
  .settings-list { background:var(--page-card-fill); box-shadow:var(--page-card-lift); border-radius:var(--page-card-radius); overflow:clip; }
</style>
