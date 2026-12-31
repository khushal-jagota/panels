<script lang="ts">
  import { createQueries, setQueryClientContext, type QueryClient } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import { createQuery } from "../../src/lib/createQuery";

  let { client, first, joined }: { client: QueryClient; first: string[]; joined: [() => Promise<string>, () => Promise<string>] } = $props();
  untrack(() => setQueryClientContext(client));
  let names = $state.raw(untrack(() => first));
  export const show = (next: string[]) => { names = next; };
  const answers = createQueries(() => ({ queries: names.map((name) => ({ queryKey: [name], queryFn: async () => name })) }));
  const left = createQuery(() => ({ queryKey: ["left"], queryFn: joined[0] }));
  const right = createQuery(() => ({ queryKey: ["right"], queryFn: joined[1] }));
</script>

<p>{JSON.stringify(answers.map((answer) => answer.data))}</p>
<output>{left.error ?? right.error ?? (left.data !== undefined && right.data !== undefined ? "both" : "waiting")}</output>
