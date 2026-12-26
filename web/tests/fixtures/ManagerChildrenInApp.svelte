<script lang="ts">
  /** The Workers list of a Manager, inside a query client that never fetches and the app's navigation. */
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import ManagerChildren from "../../src/components/ManagerChildren.svelte";
  import { provideNavigationApplication } from "../../src/lib/navigation/application.svelte";
  import { setPageWorkerPreview } from "../../src/lib/navigation/views/holderPreview.svelte";
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const navigation = provideNavigationApplication();
  setPageWorkerPreview(() => {});
  export const owner = () => navigation.owner;
</script>

<QueryClientProvider {client}><ManagerChildren principal={{ kind: "manager", id: "m" }} /></QueryClientProvider>
