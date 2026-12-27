<script lang="ts">
  import type { Snippet } from "svelte";
  import DetailsChevron from "./conversation/DetailsChevron.svelte";

  /* One line that says what is wrong. Pressed, it opens in place into the same surface, with what
     happened and the buttons that repair it. */
  let { line, tone = "red", open = $bindable(false), children, actions, ...rest }: {
    line: string;
    /** Neutral, with an amber dot: nothing is broken. */
    tone?: "red" | "neutral";
    open?: boolean;
    children: Snippet;
    actions: Snippet;
    [key: `data-${string}`]: unknown;
  } = $props();
  const id = $props.id();
</script>

<section class="problem" class:is-open={open} class:is-neutral={tone === "neutral"} {...rest}>
  <button type="button" class="error-line problem-line" aria-expanded={open} aria-controls={id} onclick={() => (open = !open)}>
    <span class="error-message">{line}</span>
    <span class="chevron"><DetailsChevron {open} /></span>
  </button>
  {#if open}
    <div class="card" {id}>
      {@render children()}
      <div class="actions">{@render actions()}</div>
    </div>
  {/if}
</section>

<style>
  .problem { --problem-surface: var(--error-surface); --problem-text: var(--tone-secondary); margin-top: var(--space-3); }
  .is-neutral { --problem-surface: var(--page-card-fill); --problem-text: var(--tone-primary); }
  .problem-line { width: 100%; border: 0; background: var(--problem-surface); color: inherit; font: inherit; font-size: var(--type-body); text-align: left; cursor: pointer; transition: filter var(--motion-fast) var(--motion-ease); }
  .is-neutral .problem-line::before { background: var(--accent-attention); }
  .problem-line:hover { filter: brightness(1.15); }
  .problem-line:focus-visible { outline: 2px solid var(--accent-bright); outline-offset: 2px; }
  .chevron { margin-left: auto; align-self: center; display: inline-flex; color: var(--tone-secondary); }
  .is-open .problem-line { border-radius: var(--radius-md) var(--radius-md) 0 0; }
  .card { background: var(--problem-surface); border-radius: 0 0 var(--radius-md) var(--radius-md); padding: 0 var(--space-3) var(--space-3) calc(var(--space-3) + 6px + var(--space-2)); color: var(--problem-text); font-size: var(--type-body); line-height: var(--leading-body); }
  .card :global(p) { margin: 0 0 var(--space-1); }
  .card :global(p a) { color: var(--link-ink); }
  .card :global(.failure) { color: var(--accent-error); }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-2); }
</style>
