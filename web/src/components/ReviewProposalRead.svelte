<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";

  // It stays when its card becomes current, so a queue refresh does not cancel and
  // restart its in-flight request.
  let { ticketId }: { ticketId: string } = $props();
  createQuery(() => queries.workspaceTicket(ticketId));
</script>
