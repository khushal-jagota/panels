<script lang="ts">
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import type { ComponentProps } from "svelte";
  import TicketStageSection from "../../src/components/TicketStageSection.svelte";
  let props: ComponentProps<typeof TicketStageSection> = $props();
  const client = new QueryClient();
</script>
<QueryClientProvider {client}><TicketStageSection {...props} /></QueryClientProvider>
