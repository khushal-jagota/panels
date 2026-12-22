<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import ChooseAgents from "../../src/components/homeSetup/ChooseAgents.svelte";
  import Office from "../../src/components/office/Office.svelte";
  import { queryClient } from "../../src/lib/queryClient";
  let { onchosen }: { onchosen: () => Promise<void> } = $props();
</script>
<QueryClientProvider client={queryClient}><Office><ChooseAgents machineId={null} home={null} {onchosen} /></Office></QueryClientProvider>
