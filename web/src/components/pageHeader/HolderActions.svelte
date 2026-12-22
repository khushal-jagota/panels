<script lang="ts">
  import { type MenuPoint } from "../../lib/contextMenu";
  /** The actions of a Manager or of the Chief: Settle or Reopen, Archive, Delete and
   *  the machine move. An archived Manager offers Restore and Delete. The page header's ••• menu and the sidebar's right-click menu on the row
   *  are both this component, so both menus hold one list. What became of Settle is bound out. */
  import { createQuery } from "@tanstack/svelte-query";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import WorkMoveDialog from "../machines/WorkMoveDialog.svelte";
  import PageActionsMenu from "./PageActionsMenu.svelte";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { restoreManager } from "../../lib/managers/restore";
  import { managerRetirement } from "../ManagerRetirementDialog.svelte";
  import { machineName } from "../../lib/ticketMachines";

  let { owner, machineId, settled = false, archived = false, error = $bindable(null), at = undefined, onclose = undefined, menuState = $bindable(false), lead = [] }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    machineId?: string;
    /** Whether the Manager is settled. A settled Manager offers Reopen and no machine move. */
    settled?: boolean;
    archived?: boolean;
    error?: unknown;
    /** A right-click menu's place; see PageActionsMenu. */
    at?: { x: number; y: number } | null;
    onclose?: (returnFocus: boolean) => void;
    menuState?: boolean | MenuPoint;
    /** Extra rows from the sidebar or Review, put first. */
    lead?: PageMenuEntry[];
  } = $props();

  const machines = createQuery(() => queries.machines());
  let move = $state<{ openDialog: () => void } | null>(null);
  let busy = $state(false);

  const retire = managerRetirement();

  async function change(write: () => Promise<unknown>): Promise<void> {
    busy = true;
    error = null;
    try {
      await write();
    } catch (err) {
      error = err instanceof Error ? err : new Error("The manager could not be updated.");
    } finally {
      busy = false;
    }
  }

  const setSettled = (id: string, next: boolean) =>
    mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/settled`, { method: "PATCH", body: { settled: next } });

  const groups = $derived<PageMenuEntry[][]>([lead, [
    ...(owner.kind !== "manager" ? []
      : archived ? [{ id: "restore", label: "Restore", disabled: busy, run: () => void change(() => restoreManager(owner.id)) }]
      : [
        { id: "settle", label: settled ? "Reopen" : "Settle", disabled: busy, run: () => void change(() => setSettled(owner.id, !settled)) },
        { id: "archive", label: "Archive…", disabled: busy, run: () => retire("archive", owner.id) }
      ]),
    ...(settled ? [] : [{ id: "move", label: "Move machine…", value: machineName(undefined, machineId, machines.data?.machines), run: () => move?.openDialog() }])
  ], owner.kind === "manager" ? [{ id: "delete", label: "Delete…", destructive: true, disabled: busy, run: () => retire("delete", owner.id) }] : []]);
</script>

<WorkMoveDialog bind:this={move} {owner} currentMachineId={machineId} trigger="status" />
<PageActionsMenu {groups} {at} {onclose} bind:menuState />
