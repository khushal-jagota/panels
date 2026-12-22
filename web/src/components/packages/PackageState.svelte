<script lang="ts">
  /* A quiet word with a tick, in place of the button: "Added" or "Published". */
  let { word }: { word: string } = $props();
</script>

<span class="state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9" /></svg>{word}</span>

<style>
  .state { display:inline-flex; align-items:center; gap:5px; height:var(--button-height); padding-right:4px; font-size:var(--type-small); color:var(--tone-tertiary); white-space:nowrap; }
  svg { width:14px; height:14px; }
</style>
