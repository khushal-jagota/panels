<script lang="ts">
  let { text, files }: { text: string; files: string[] } = $props();
</script>

<div class="text">
  <pre>{text}</pre>
  {#if files.length}
    <p>Files</p>
    <ul>{#each files as file}<li>{file}</li>{/each}</ul>
  {/if}
</div>

<style>
  .text { color:var(--tone-secondary); font-size:var(--type-small); overflow-wrap:anywhere; }
  pre { margin:0; max-height:360px; overflow:auto; padding:var(--space-3); border-radius:var(--radius-md); background:var(--surface-recessed); color:var(--tone-primary); font:var(--type-code)/1.6 var(--font-mono); white-space:pre-wrap; }
  p { margin:var(--space-3) 0 var(--space-1); }
  ul { margin:0; padding-left:1.25em; font-family:var(--font-mono); line-height:1.6; }
</style>
