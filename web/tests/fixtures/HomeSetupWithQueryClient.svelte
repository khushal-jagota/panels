<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import HomeSetup from "../../src/components/homeSetup/HomeSetup.svelte";
  import { queryClient } from "../../src/lib/queryClient";
</script>
<QueryClientProvider client={queryClient}><HomeSetup /></QueryClientProvider>
