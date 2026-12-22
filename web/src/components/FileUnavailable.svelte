<script lang="ts">
  let { name }: { name: string } = $props();
</script>

<div class="file-unavailable" role="status" data-file-unavailable>
  <h2>This file is not available</h2>
  <p class="name">{name}</p>
  <p>It was moved or deleted, or Regular Staff does not serve it.</p>
</div>

<style>
  /* The same place and type as a file that did not load (FileWait). */
  .file-unavailable { display: grid; place-content: center; justify-items: center; gap: var(--space-1); height: 100%; padding: var(--space-5); text-align: center; color: var(--text-muted); }
  h2 { margin: 0; font-size: var(--type-body); font-weight: var(--weight-title); color: var(--text-strong); }
  p { margin: 0; }
  .name { color: var(--text-strong); overflow-wrap: anywhere; }
</style>
