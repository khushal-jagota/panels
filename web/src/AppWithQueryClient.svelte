<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import App from "./App.svelte";
  import { queryClient } from "./lib/queryClient";
</script>

<!-- The client must sit above App, because App reads a query itself. -->
<QueryClientProvider client={queryClient}>
  <App />
</QueryClientProvider>
