<script lang="ts">
  /** The place of a page that the agent still writes. */
  let { name = "", isTall = false }: { name?: string; isTall?: boolean } = $props();
</script>

<div class="coming" class:tall={isTall} data-chat-page-coming role="img" aria-label={name ? `Loading ${name}` : "HTML is on its way"}>
  {#each isTall ? [38, 92, 84, 56] : [100] as width}<span class="skeleton-line" style:width={`${width}%`}></span>{/each}
</div>

<style>
  /* One quiet line in the bubble, because the HTML can still be small. */
  .coming { display:flex; align-items:center; width:120px; max-width:100%; height:22px; }
  .tall { box-sizing:border-box; flex-direction:column; align-items:stretch; gap:14px; width:100%; height:auto; min-height:640px; margin:var(--space-3) 0; padding:20px; border-radius:8px; background:var(--skeleton-block); }
  .tall .skeleton-line:first-child { height:16px; margin-bottom:6px; }
</style>
