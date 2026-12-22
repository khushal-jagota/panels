<script lang="ts">
  import { setQueryClientContext, type QueryClient } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import { createQueryList } from "../../src/lib/queryList";

  let { client, first }: { client: QueryClient; first: string[] } = $props();
  untrack(() => setQueryClientContext(client));
  let names = $state.raw(untrack(() => first));
  export const show = (next: string[]) => { names = next; };
  const answers = createQueryList(() => names.map((name) => ({ queryKey: [name], queryFn: async () => name })));
</script>

<p>{JSON.stringify(answers.data)}</p>
