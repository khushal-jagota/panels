<script lang="ts">
  /** The workflow of a Worker type inside the query client that it reads the proposal messages through. */
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import WorkerTypeWorkflow from "../../src/components/settings/workerType/WorkerTypeWorkflow.svelte";
  import { queryClient } from "../../src/lib/queryClient";
  import type { WorkerTypeRecord } from "../../src/lib/types";
  let { record }: { record: WorkerTypeRecord } = $props();
</script>

<QueryClientProvider client={queryClient}><WorkerTypeWorkflow {record} /></QueryClientProvider>
