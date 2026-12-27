<script lang="ts">
  let { name, onclick }: { name: string; onclick: (event: MouseEvent) => void } = $props();
</script>

<button type="button" class="sp-open" title="Open" aria-label={`Open ${name}`} {onclick}>
  <svg class="sp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" /></svg>
</button>
