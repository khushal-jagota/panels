<script lang="ts">
  import type { Snippet } from "svelte";

  let { label, attributes = {}, children }: {
    label: string;
    attributes?: Record<string, string | undefined>;
    children: Snippet;
  } = $props();
</script>

<div class="picker-rail" role="group" aria-label={label} {...attributes}>
  {@render children()}
</div>

<style>
  .picker-rail {
    display: flex; flex-direction: column;
    border-inline-end: var(--border-hairline) solid var(--border-color);
    padding-block: var(--space-1);
  }
</style>
