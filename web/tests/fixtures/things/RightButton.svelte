<script lang="ts">
  let { open, toggle }: { open: boolean; toggle: () => void } = $props();
</script>
<button data-right-button aria-pressed={open} onclick={toggle}>Changes</button>
