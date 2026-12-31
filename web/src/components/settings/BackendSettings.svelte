<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import MachineChoice from "../machines/MachineChoice.svelte";
  import BackendMachineSettings from "./BackendMachineSettings.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  const machines = createQuery(() => queries.machines());
  /** `detail` is the machine that a link names. */
  let { detail = null }: { detail?: string | null } = $props();
  let selectedMachineId = $derived(detail);
  const machine = $derived(machines.data?.machines.find(item => item.machine_id === selectedMachineId) ?? machines.data?.machines.find(item => item.is_home));
</script>

{#snippet machineChoice()}
  {#if machine}<MachineChoice machines={machines.data?.machines ?? []} value={machine.machine_id} onchange={value => selectedMachineId = value} />{/if}
{/snippet}
{#if machine}
  {#key machine.machine_id}
    <BackendMachineSettings machineId={machine.machine_id} {machineChoice} />
  {/key}
{:else}
  <SettingsPage title="Backends">
    <SettingsRead error={machines.error} hasData={false} onRetry={() => machines.refetch()} loadingText="Loading machines…" failure="Could not read machines." rows={5}>{""}</SettingsRead>
  </SettingsPage>
{/if}
