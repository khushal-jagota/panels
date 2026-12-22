<script lang="ts">
  import { createQueries, setQueryClientContext, type QueryClient } from "@tanstack/svelte-query";
  import { untrack } from "svelte";

  let { client, first }: { client: QueryClient; first: string[] } = $props();
  untrack(() => setQueryClientContext(client));
  let names = $state.raw(untrack(() => first));
  export const show = (next: string[]) => { names = next; };
  const answers = createQueries(() => ({ queries: names.map((name) => ({ queryKey: [name], queryFn: async () => name })) }));
</script>

<p>{JSON.stringify(answers.map((answer) => answer.data))}</p>
