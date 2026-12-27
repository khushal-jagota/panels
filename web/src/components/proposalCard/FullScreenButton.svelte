<script lang="ts">
  let { name, onclick }: { name: string; onclick: () => void } = $props();
</script>

<button type="button" class="sp-full" title="Full screen" aria-label={`Show ${name} on the full screen`} {onclick}>
  <svg class="sp-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" /></svg>
</button>
