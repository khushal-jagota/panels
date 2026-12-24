<script lang="ts">
  /** A Reviewer's face and name on one line: in a list, and closer together on the Reviewer key. */
  import ReviewerFace from "./ReviewerFace.svelte";

  let { value, name, close = false, after = false }: { value: string; name: string; close?: boolean; after?: boolean } = $props();
</script>

<span class="reviewer-name" class:close>{#if after}{name}<ReviewerFace {value} />{:else}<ReviewerFace {value} />{name}{/if}</span>

<style>
  .reviewer-name { display:inline-flex; flex:none; align-items:center; gap:var(--space-2); white-space:nowrap; }
  .close { gap:var(--space-1); }
</style>
