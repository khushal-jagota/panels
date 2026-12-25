<script lang="ts">
  import type { SettingsSection } from "../../lib/settings/address";
  import DestinationIcon from "../DestinationIcon.svelte";

  let { section }: { section: SettingsSection | "iphone" } = $props();
</script>

{#if section === "usage"}<DestinationIcon name="usage" />
{:else if section === "archived"}<DestinationIcon name="settled" />
{:else if section === "machines"}<DestinationIcon name="vps" />
{:else}
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if section === "appearance"}<circle cx="12" cy="12" r="7.5" /><path d="M12 4.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" />
    {:else if section === "notifications"}<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5h-14z" /><path d="M10 20.25h4" />
    {:else if section === "agents"}<circle cx="12" cy="8.5" r="3.25" /><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0" />
    {:else if section === "projects"}<path d="M4 17.5v-10a1.75 1.75 0 0 1 1.75-1.75h4l2.25 2.5h6.25A1.75 1.75 0 0 1 20 10v7.5a1.75 1.75 0 0 1-1.75 1.75H5.75A1.75 1.75 0 0 1 4 17.5z" />
    {:else if section === "workers"}<path d="M12 4.5l8 4-8 4-8-4z" /><path d="M4 12.75l8 4 8-4" />
    {:else if section === "packages"}<path d="M12 4l7 3.75v8.5L12 20l-7-3.75v-8.5z" /><path d="M5 7.75l7 3.75 7-3.75M12 11.5V20" />
    {:else if section === "schedules"}<circle cx="12" cy="12" r="7.75" /><path d="M12 7.75V12l2.75 1.75" />
    {:else if section === "self-improving"}<path d="M4.5 17l5-5 3.5 3.5 6.5-7" /><path d="M14.5 8.5h5v5" />
    {:else if section === "devices"}<path d="M10.5 17H4.75a1.25 1.25 0 0 1-1.25-1.25v-9A1.25 1.25 0 0 1 4.75 5.5h12.5a1.25 1.25 0 0 1 1.25 1.25V8" /><rect x="14" y="10.5" width="6.5" height="9.5" rx="1.5" />
    {:else if section === "backends"}<rect x="4" y="5" width="16" height="14" rx="2.75" /><path d="M8 10l2.5 2L8 14M13 14h3" />
    {:else if section === "github"}<circle cx="7" cy="6" r="2.25" /><circle cx="7" cy="18" r="2.25" /><circle cx="17" cy="8.5" r="2.25" /><path d="M7 8.25v7.5M17 10.75c0 3.25-4 3-7 4" />
    {:else if section === "diagnostics"}<path d="M3.5 12h4l2-5 4 10 2-5h5" />
    {:else if section === "stickers"}<path d="M20 13V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h6z" /><path d="M13 20v-4a3 3 0 0 1 3-3h4M9 9.5v.5M15 9.5v.5" />
    {:else}<rect x="7" y="3.5" width="10" height="17" rx="2.5" /><path d="M11 17.5h2" />{/if}
  </svg>
{/if}
