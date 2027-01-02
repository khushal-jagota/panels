<script lang="ts">
  import { QueryClientProvider, type QueryClient } from "@tanstack/svelte-query";
  import { shownTopLine } from "../../../src/lib/stage/frame.svelte";
  import { ThingPage, type ThingAddress, type ThingKind } from "../../../src/lib/things";
  let { client, address }: { client: QueryClient; address: ThingAddress & { kind: ThingKind } } = $props();
</script>
<QueryClientProvider {client}>
  {@render shownTopLine()?.()}
  <ThingPage {address} />
</QueryClientProvider>
