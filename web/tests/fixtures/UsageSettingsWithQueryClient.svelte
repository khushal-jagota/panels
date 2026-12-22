<script lang="ts">
  /** The Usage page inside the test's own query client, so the test can send it change signals. */
  import { QueryClientProvider, type QueryClient } from "@tanstack/svelte-query";
  import UsageSettings from "../../src/components/settings/UsageSettings.svelte";
  let { client }: { client: QueryClient } = $props();
</script>

<QueryClientProvider {client}><UsageSettings tab="tokens" /></QueryClientProvider>
