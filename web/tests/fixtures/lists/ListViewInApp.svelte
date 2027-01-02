<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import { ListView } from "../../../src/lib/lists";
  import type { ListsHost } from "../../../src/lib/lists";
  import { queryClient } from "../../../src/lib/queryClient";

  let { host }: { host: ListsHost } = $props();
</script>

<QueryClientProvider client={queryClient}><ListView of={{ kind: "list", id: "creators" }} place="list" size="whole" {host} /></QueryClientProvider>
