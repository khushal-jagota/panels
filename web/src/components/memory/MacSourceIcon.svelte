<script lang="ts">
  import type { MacSource } from "../../../../server/memory/contracts";
  let { source, size }: { source: MacSource; size: number } = $props();
</script>

<svg viewBox="0 0 24 24" style:width={`${size}px`} style:height={`${size}px`} aria-hidden="true">
  {#if source === "imessage"}
    <rect width="24" height="24" rx="5.6" fill="#35c759" /><path d="M12 5.6c-4 0-7.1 2.5-7.1 5.7 0 2 1.2 3.7 3.1 4.7-.1.9-.5 1.6-1.1 2.3 1.4-.1 2.6-.6 3.5-1.4.5.1 1 .1 1.6.1 4 0 7.1-2.5 7.1-5.7S16 5.6 12 5.6z" fill="#fff" />
  {:else}
    <rect width="24" height="24" rx="5.6" fill="#b9b3a8" /><rect x="4.4" y="4" width="13.6" height="16" rx="2.2" fill="#fbf8f2" /><path d="M19.6 6v3M19.6 10.5v3M19.6 15v3" stroke="#fbf8f2" stroke-width="1.8" stroke-linecap="round" /><circle cx="11.2" cy="9.8" r="2.5" fill="#8d867a" /><path d="M6.6 16.8c.3-2.5 2.2-3.7 4.6-3.7s4.3 1.2 4.6 3.7z" fill="#8d867a" />
  {/if}
</svg>
