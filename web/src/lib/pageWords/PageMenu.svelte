<script lang="ts">
  import { copyToClipboard } from "../clipboard";
  import type { MenuRow } from "./contracts";
  import Icon from "./Icon.svelte";
  import SmallMenu from "./SmallMenu.svelte";

  /** The menu "…" of a page. `markdown` is the function of `PageWords`. The page adds its own rows. */
  let { markdown, rows = [] }: { markdown: () => string; rows?: readonly MenuRow[] } = $props();

  let button = $state<HTMLButtonElement>();
  let isOpen = $state(false);
  let said = $state("");

  async function copy(): Promise<void> {
    said = await copyToClipboard(markdown()) ? "Copied" : "Could not copy";
    setTimeout(() => (said = ""), 1100);
  }
</script>

<span class="page-menu">
  {#if said}<span class="said" role="status">{said}</span>{/if}
  <button type="button" class:held={isOpen} aria-label="More" title="More" aria-haspopup="menu" aria-expanded={isOpen} bind:this={button} onclick={() => (isOpen = !isOpen)}><Icon name="more" /></button>
</span>
{#if isOpen && button}
  <SmallMenu at={button} label="This page" placement="bottom-end" width={230} onclose={() => { isOpen = false; button?.focus(); }}
    rows={[{ id: "copy-markdown", name: "Copy as Markdown", icon: "copy", run: copy }, ...rows]} />
{/if}

<style>
  .page-menu { display:inline-flex; align-items:center; gap:var(--space-2); }
  .said { color:var(--tone-secondary); font:450 var(--type-small)/20px var(--font-ui); }
  button { display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); cursor:pointer; }
  button.held { background:var(--key-held); box-shadow:var(--key-held-shadow); color:var(--tone-strong); }
  @media (hover:hover) {
    button { transition:var(--key-motion); }
    button:hover:not(.held) { box-shadow:inset 0 0 0 99px var(--key-step), var(--key-shadow); translate:0 var(--key-lift); color:var(--tone-strong); }
    button:active:not(.held) { box-shadow:inset 0 0 0 99px var(--key-step-press), var(--key-press-shadow); translate:0 var(--key-sink); }
  }
</style>
