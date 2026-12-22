<script lang="ts">
  import { setQueryClientContext, type QueryClient } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import { workingCrews } from "../../src/lib/crew/workingCrews.svelte";
  import type { ViewWorkingTicket } from "../../src/lib/navigation/contracts";

  let { client, first }: { client: QueryClient; first: ViewWorkingTicket[] } = $props();
  untrack(() => setQueryClientContext(client));
  let tickets = $state.raw(untrack(() => first));
  export const show = (next: ViewWorkingTicket[]) => { tickets = next; };
  const crews = workingCrews(() => tickets);
</script>

<p>{JSON.stringify(crews.of("m"))}</p>
