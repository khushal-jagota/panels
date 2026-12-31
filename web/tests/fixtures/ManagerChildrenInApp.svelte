<script lang="ts">
  /** The Workers list of a Manager, inside a query client that never fetches and the app's navigation. */
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import ManagerChildren from "../../src/components/ManagerChildren.svelte";
  import { provideNavigationApplication } from "../../src/lib/navigation/application.svelte";
  import { setPageWorkerPreview } from "../../src/lib/navigation/views/holderPreview.svelte";
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const navigation = provideNavigationApplication();
  setPageWorkerPreview(() => {});
  export const app = () => navigation;
  export const owner = () => navigation.owner;
  let { id = "m" }: { id?: string } = $props();
  let onPage = $state(true);
  /** The person leaves the page, or comes back to it. */
  export const show = (on: boolean) => { onPage = on; };
</script>

<QueryClientProvider {client}>{#if onPage}<ManagerChildren principal={{ kind: "manager", id }} />{/if}</QueryClientProvider>
