<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import BriefConfiguration from "../../src/components/BriefConfiguration.svelte";
  import { queryClient } from "../../src/lib/queryClient";
  import type { TicketDetail } from "../../src/lib/types";
  let { ticket }: { ticket: { detail: TicketDetail } } = $props();
</script>
<QueryClientProvider client={queryClient}><BriefConfiguration detail={ticket.detail} /></QueryClientProvider>
