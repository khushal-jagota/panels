<script lang="ts">
  /* The key at the end of a stopped row. It has the look of a step's Reviewer key (StageReviewer.svelte). */
  let { name, state = "Signed out", action = "Sign in again", newKey = false, onclick }: { name: string; state?: string; action?: string; /** The account works with a key that a person made. */ newKey?: boolean; onclick: () => void } = $props();
</script>

<span class="stage-reviewer">
  <button type="button" class="reviewer-key" aria-label={newKey ? `${name} needs a new key. Use a new key` : `${name}, ${state.toLowerCase()}. ${action}`} {onclick}>
    {#if !newKey}<span class="label">{state}</span>{/if}
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5H13v11H9.5M2.5 8H10M7 5l3 3-3 3" /></svg>
    <span>{newKey ? "Use a new key" : action}</span>
  </button>
</span>

<style>
  .stage-reviewer { display:flex; flex:none; }
  .reviewer-key { position:relative; display:inline-flex; align-items:center; gap:var(--space-2); min-height:42px; padding:0 var(--space-4) 0 var(--space-3); border:0; border-radius:var(--radius-lg); background:none; color:var(--cv-narration-ink); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); white-space:nowrap; cursor:pointer; transition:background-color var(--motion-base) var(--motion-ease), color var(--motion-base) var(--motion-ease); }
  .label { color:var(--cv-system-ink); }
  svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .reviewer-key:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--focus-width)); }
  .stage-reviewer .reviewer-key:is(:hover, :active) { background:var(--control-approver-fill-hover); color:var(--control-lit-ink); }
  .stage-reviewer .reviewer-key:is(:hover, :active) .label { color:color-mix(in srgb, var(--control-lit-ink) 78%, transparent); }
  /* The words end where the text of the page ends. A row inside an open card has a smaller edge. */
  @media (max-width:720px) {
    .reviewer-key { padding-inline:var(--space-2) var(--space-4); }
    :global(.expanding.inside) .reviewer-key { padding-right:10px; }
  }
</style>
