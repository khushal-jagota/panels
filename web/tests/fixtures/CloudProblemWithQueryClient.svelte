<script lang="ts">
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import type { CloudProblem } from "../../../server/shared/cloud";
  import CloudProblemLine from "../../src/components/cloud/CloudProblemLine.svelte";
  let { problem }: { problem: CloudProblem } = $props();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
</script>
<QueryClientProvider {client}><CloudProblemLine cloud={{ state: "stopped", since_ms: 1, problem }} owner={{ kind: "ticket", id: "t_1" }} machineId="box" conversationId={null} agent="codex" isDone /></QueryClientProvider>
