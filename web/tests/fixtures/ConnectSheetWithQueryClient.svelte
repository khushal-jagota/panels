<script lang="ts">
  /** The connect sheet inside a query client that already holds the list of services. */
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import ConnectSheet from "../../src/components/connections/ConnectSheet.svelte";
  const client = new QueryClient();
  client.setQueryData(["connection-catalog"], { byId: new Map([["slack", { service: "slack", ways: ["sign_in"] }], ["gmail", { service: "gmail", ways: ["google"] }]]) });
</script>

<QueryClientProvider {client}><ConnectSheet /></QueryClientProvider>
