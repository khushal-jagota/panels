<script lang="ts">
  import type { CloudProblem, KeptCloudWork } from "../../../../server/shared/cloud";
  import { changedWork, deleteWithWork, tryAgain } from "../../lib/cloud/requests";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import DangerButton from "../connections/DangerButton.svelte";
  import KeptWorkList from "../settings/KeptWorkList.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";

  /* A cloud computer that stays after its task or its Manager was deleted: it holds work, or it does not start for the check. */
  let { machineId, problem }: { machineId: string; problem: Extract<CloudProblem, { kind: "work_not_pushed" | "setup_failed" }> } = $props();
  /** What the home found at a press, when it is not what the person saw. */
  let found = $state<KeptCloudWork | null>(null);
  const work = $derived(found ?? (problem.kind === "work_not_pushed" ? problem : null));
  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  async function act(words: string, action: () => Promise<unknown>): Promise<void> {
    busy = words;
    error = null;
    try { await action(); }
    catch (cause) {
      const changed = changedWork(cause);
      // The first check of a computer that does not start only shows its work.
      if (!changed || work) error = errorMessage(cause);
      if (changed) found = changed;
    } finally { busy = null; }
  }
</script>

<SettingsRow label="Deleted task" description={problem.kind === "setup_failed" ? "This cloud computer couldn’t start." : "Work that is not pushed"} rowId={`cloud:left:${machineId}`} stack={problem.kind === "setup_failed"} {error}>
  {#snippet control()}
    {#if problem.kind === "setup_failed"}<Button variant="secondary" disabled={busy !== null} onclick={() => void act("Starting…", () => tryAgain(machineId))}>Restart and retry</Button>{/if}
    <DangerButton label="Delete it with the work…" question="Delete the work" {busy} onconfirm={() => void act("Deleting…", () => deleteWithWork(machineId, work ?? { kept: [], count: 0 }))} />
  {/snippet}
  {#snippet after()}{#if work}<KeptWorkList kept={work.kept} count={work.count} />{/if}{/snippet}
</SettingsRow>
