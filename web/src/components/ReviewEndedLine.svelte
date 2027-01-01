<script lang="ts">
  /** Says why a part of the Review card no longer waits, in the place of its buttons. */
  import Button from "./Button.svelte";
  import type { EndedPart } from "../lib/review/endedPart";
  let { words, ended }: { words: string; ended: EndedPart } = $props();
</script>

<div class="ended" data-deck-still data-review-ended><p role="status">{words}</p><Button variant="secondary" data-review-leave-ended onclick={ended.leave}>{ended.label}</Button></div>

<style>
  .ended { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--space-2) var(--space-3); min-height:37px; margin-top:var(--space-3); }
  p { margin:0; color:var(--tone-secondary); font-size:var(--type-small); line-height:18px; }
</style>
