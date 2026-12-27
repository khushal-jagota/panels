<script lang="ts">
  import { shownConnection } from "../../lib/connectionSign";
  import { installedOnPhone } from "../../lib/phone/isInstalled";

  const installed = installedOnPhone();
</script>

{#if installed && $shownConnection !== "connected"}
  <p role="status" data-connection-line>{$shownConnection === "offline" ? "This phone is offline." : "Can’t reach your home."} Work waits until it’s back.</p>
{/if}

<style>
  p { flex: none; margin: 0; padding: var(--space-2) var(--space-4); background: var(--surface-2); color: var(--text-muted); font-size: var(--type-small); }
</style>
