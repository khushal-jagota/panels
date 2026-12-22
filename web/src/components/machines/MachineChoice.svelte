<script lang="ts">
  import type { Machine } from "../../lib/machines/contracts";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import MachineSymbol from "./MachineSymbol.svelte";
  let { machines, value, onchange }: {
    machines: readonly Machine[];
    value: string;
    onchange: (machineId: string) => void;
  } = $props();
</script>

<ChoiceMenu label="Machine" variant="ghost" {value} {onchange} options={machines.map(machine => ({ value: machine.machine_id, label: machine.name }))}>
  {#snippet icon(id)}
    {@const machine = machines.find(item => item.machine_id === id)}
    <span class="mark" data-machine-color={machine?.color}><MachineSymbol icon={machine?.icon} /></span>
  {/snippet}
</ChoiceMenu>

<style>
  .mark { display:flex; color:var(--machine-color, var(--tone-tertiary)); }
</style>
