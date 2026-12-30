<script lang="ts">
  import MacSourceIcon from "../memory/MacSourceIcon.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";

  /* A service's mark from the one picture of all marks, or the first letter of its name. */
  let { service, name, size = 16 }: { service: string; name: string; size?: number } = $props();
  const catalog = createQuery(() => queries.connectionCatalog());
  const place = $derived(catalog.data?.byId.get(service)?.icon ?? null);
  const scale = $derived(size / 48);
</script>

{#if service === "imessage"}
  <MacSourceIcon source="imessage" {size} />
{:else if place}
  <span class="service-icon" aria-hidden="true" style:width="{size}px" style:height="{size}px"
    style:background-size="{2150 * scale}px {2100 * scale}px" style:background-position="{-place[0] * scale}px {-place[1] * scale}px"></span>
{:else}
  <span class="service-letter" aria-hidden="true" style:width="{size}px" style:height="{size}px" style:font-size="{size * 0.62}px">{catalog.isPending ? "" : name.charAt(0).toUpperCase()}</span>
{/if}

<style>
  .service-icon, .service-letter { flex:none; display:grid; place-items:center; }
  .service-icon { background-image:url("/assets/connections/icons-dark.webp"); background-repeat:no-repeat; }
  :global(html[data-theme="light"]) .service-icon { background-image:url("/assets/connections/icons-light.webp"); }
  .service-letter { border-radius:25%; background:var(--surface-input); color:var(--tone-primary); font-weight:600; line-height:1; }
</style>
