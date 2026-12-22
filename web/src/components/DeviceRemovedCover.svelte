<script lang="ts">
  import Button from "./Button.svelte";

  /* The owner removed this browser on the Devices list. It erased what it kept. Starting again
     makes it a new device. */
</script>

<div class="device-removed-cover" role="alertdialog" aria-modal="true" aria-labelledby="device-removed-title" data-device-removed>
  <img src="/static/icon-192.png" alt="" />
  <h1 id="device-removed-title">This browser was removed from your Regular Staff</h1>
  <p>It erased what it kept and can no longer see or send anything.</p>
  <Button variant="secondary" onclick={() => location.reload()}>Start again</Button>
</div>

<style>
  .device-removed-cover { position:fixed; inset:0; z-index:1000; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:var(--space-3); padding:var(--page-gutter); text-align:center; background:var(--surface-recessed); }
  .device-removed-cover img { width:56px; height:56px; opacity:.5; }
  .device-removed-cover h1 { margin:0; font-size:var(--type-page-title); font-weight:var(--weight-page-title); color:var(--tone-strong); }
  .device-removed-cover p { margin:0 0 var(--space-2); color:var(--tone-secondary); }
</style>
