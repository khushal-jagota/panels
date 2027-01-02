<script lang="ts">
  import SystemLine from "./SystemLine.svelte";
</script>

<div class="conversation-empty" data-conversation-empty data-conversation-empty-bare>
  <SystemLine align="center">No messages yet</SystemLine>
</div>

<style>
  .conversation-empty { display: flex; align-items: center; justify-content: center; flex: 1 0 auto; align-self: stretch; }
</style>
