<script lang="ts">
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import MachineIdentity from "../../src/components/machines/MachineIdentity.svelte";
  import CloudMachineRow from "../../src/components/cloud/CloudMachineRow.svelte";
  import type { Machine } from "../../src/lib/machines/contracts";
  import { untrack } from "svelte";
  import type { TicketLocale } from "../../src/lib/ticketMachines";
  let { machines, locale, machineId, cloud }: { machines: Machine[]; locale?: TicketLocale; machineId?: string; cloud?: { on: boolean; computers: object[] } } = $props();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const seed = (key: string, body: object) => client.setQueryData([key], { body, epoch: null, revision: null, decodedBytes: 0 });
  untrack(() => {
    seed("machines", { machines });
    if (!cloud) return;
    seed("cloud-computers", cloud);
    seed("connections", { accounts: [], cloud_accounts: [] });
    seed("agent-sign-ins", { sign_ins: [{ backend_key: "one", agents: ["one"], kind: "address", state: "none" }] });
    client.setQueryData(["drivers"], { drivers: [] });
  });
</script>
<QueryClientProvider {client}><MachineIdentity {locale} {machineId} showName />{#if cloud}<CloudMachineRow />{/if}</QueryClientProvider>
