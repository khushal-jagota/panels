<script lang="ts">
  import { copyToClipboard } from "../../lib/clipboard";
  import Button from "../Button.svelte";

  let { text, label }: { text: string; label: string } = $props();
  let copied = $state(false);
</script>

<div class="copy-line"><span aria-label={label}>{text}</span><Button onclick={async () => { copied = await copyToClipboard(text); }}>{copied ? "Copied" : "Copy"}</Button></div>

<style>
  .copy-line { display:flex; align-items:center; gap:var(--space-2); padding:var(--space-1) var(--space-1) var(--space-1) var(--space-3); border-radius:var(--radius-md); background:var(--surface-recessed); }
  /* A person can still select it where the browser has no clipboard. */
  span { flex:1; min-width:0; overflow-x:auto; scrollbar-width:none; white-space:nowrap; font:var(--type-code)/20px var(--font-mono); color:var(--tone-primary); }
</style>
