<script lang="ts">
  import Button from "../Button.svelte";

  /* A button that turns while the server works, and keeps its width. */
  let { word, label = word, variant, waiting, onclick, disabled=false }: { disabled?:boolean; word: string; label?: string; variant: "primary" | "secondary"; waiting: boolean; onclick: (event: MouseEvent) => void } = $props();
</script>

<Button {variant} disabled={waiting||disabled} aria-label={label} aria-busy={waiting} class="waiting-button" {onclick}>
  <span class:unseen={waiting}>{word}</span>{#if waiting}<span class="spinner" aria-hidden="true"></span>{/if}
</Button>

<style>
  :global(.waiting-button) { position:relative; }
  .unseen { visibility:hidden; }
  .spinner { position:absolute; inset:0; margin:auto; }
</style>
