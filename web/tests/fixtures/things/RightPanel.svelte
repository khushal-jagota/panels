<script lang="ts">
  let { show }: { show: (version: number | null) => void } = $props();
</script>
<button data-show-older onclick={() => show(7)}>An older state</button>
