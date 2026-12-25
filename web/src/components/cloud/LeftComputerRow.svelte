<script lang="ts">
  import type { CloudProblem } from "../../../../server/shared/cloud";
  import { deleteWithWork } from "../../lib/cloud/requests";
  import { errorMessage } from "../../lib/ui";
  import DangerButton from "../connections/DangerButton.svelte";
  import KeptWorkList from "../settings/KeptWorkList.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  /* A cloud computer that stays for its work after its task or its Manager was deleted. */
  let { machineId, work }: { machineId: string; work: Extract<CloudProblem, { kind: "work_not_pushed" }> } = $props();
  let busy = $state(false);
  let error = $state<string | null>(null);
  async function remove(): Promise<void> {
    busy = true;
    error = null;
    try { await deleteWithWork(machineId, work); }
    catch (cause) { error = errorMessage(cause); }
    finally { busy = false; }
  }
</script>

<SettingsRow label="Deleted task" description="Work that is not pushed" rowId={`cloud:left:${machineId}`} {error}>
  {#snippet control()}<DangerButton label="Delete it with the work…" question="Delete the work" busy={busy ? "Deleting…" : null} onconfirm={() => void remove()} />{/snippet}
  {#snippet after()}<KeptWorkList kept={work.kept} count={work.count} />{/snippet}
</SettingsRow>
