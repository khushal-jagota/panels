<script lang="ts">
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import { untrack, type ComponentProps } from "svelte";
  import TicketFieldBody from "../../src/components/TicketFieldBody.svelte";
  import type { WorkspaceFieldBody } from "../../src/lib/ticketWorkspace/contracts";
  let { field, ...props }: { field: WorkspaceFieldBody } & Omit<ComponentProps<typeof TicketFieldBody>, "ticketId" | "name"> = $props();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  untrack(() => client.setQueryData(["ticket", field.ticket_id, "workspace", "field", field.field], { body: field, epoch: null, revision: null, decodedBytes: 0 }));
</script>
<QueryClientProvider {client}><TicketFieldBody {...props} ticketId={field.ticket_id} name={field.field} /></QueryClientProvider>
