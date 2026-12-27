<script lang="ts">
  let { rows, label, icon = false }: { rows: number; label: string; icon?: boolean } = $props();
  const WIDTHS = [120, 180, 96, 150];
</script>

<span class="skeleton-status" role="status">{label}</span>
<div class="rows" aria-hidden="true">
  {#each Array.from({ length: rows }, (_, index) => index) as index (index)}
    <div class="row">{#if icon}<span class="mark"></span>{/if}<span class="line" style:width="{WIDTHS[index % WIDTHS.length]}px"></span></div>
  {/each}
</div>

<style>
  .rows { animation:row-skeletons-in var(--skeleton-fade) var(--timing-ease) var(--skeleton-delay) both; }
  .row { display:flex; align-items:center; gap:9px; height:42px; }
  .row:has(.mark) { padding:0 var(--space-4); }
  .mark, .line { height:10px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  .mark { width:16px; height:16px; }
  @keyframes row-skeletons-in { from { opacity:0; } }
  @media (prefers-reduced-motion:reduce) { .rows { animation:none; } }
</style>
