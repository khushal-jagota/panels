<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { setUpCloud } from "../../lib/cloud/setup";
  import { readSetupFacts } from "../../lib/cloud/setupFacts.svelte";
  import { cloudAgent, setupSteps } from "../../lib/cloud/setupSteps";
  import { cloudComputersLine } from "../../lib/cloud/words";
  import { CLOUD } from "../../lib/machines/knownMachines.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import Button from "../Button.svelte";
  import MachineSymbol from "../machines/MachineSymbol.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  /* All cloud computers together, as one row in the list of machines. */
  const setup = readSetupFacts();
  const computers = createQuery(() => ({ ...queries.cloudComputers(), notifyOnChangeProps: "all" as const }));
  const agent = $derived(setup.facts && cloudAgent(setup.facts));
  const ready = $derived(agent !== null && setup.facts !== null && setupSteps(agent, setup.facts).every(step => step.done));
  const all = $derived(computers.data?.computers ?? []);
</script>

{#snippet lead()}<span class="cloud-mark" data-machine-color={CLOUD.color}><MachineSymbol icon={CLOUD.icon} /></span>{/snippet}
{#if computers.data && (computers.data.on || all.length > 0)}
  {#if ready || all.length > 0}
    <SettingsRow label={CLOUD.name} {lead} description={cloudComputersLine(all)} href={settingsHref("machines", "cloud")} rowId="machines:cloud" />
  {:else if agent !== null}
    <SettingsRow label={CLOUD.name} {lead} description="Not set up" rowId="machines:cloud">
      {#snippet control()}<Button variant="secondary" onclick={() => setUpCloud({ agent })}>Set up</Button>{/snippet}
    </SettingsRow>
  {/if}
{/if}

<style>
  .cloud-mark { display:flex; color:var(--machine-color); }
</style>
