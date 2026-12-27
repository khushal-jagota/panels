<script lang="ts">
  /** The place of a page that the agent still writes. */
  let { name = "", isTall = false }: { name?: string; isTall?: boolean } = $props();
</script>

<div class="coming" class:tall={isTall} data-chat-page-coming role="img" aria-label={name ? `Loading ${name}` : "HTML is on its way"}>
  {#each [38, 92, 84, 56] as width}<span class="skeleton-line" style:width={`${width}%`}></span>{/each}
</div>

<style>
  .coming { box-sizing:border-box; display:flex; flex-direction:column; gap:14px; width:100%; min-height:132px; margin:var(--space-3) 0; padding:20px; border-radius:8px; background:var(--skeleton-block); }
  .tall { min-height:640px; }
  .skeleton-line:first-child { height:16px; margin-bottom:6px; }
</style>
