<script lang="ts">
  import { takeFromReview } from "../lib/review/ownActs";
  import { type MenuPoint } from "../lib/contextMenu";
  import { createQuery } from "@tanstack/svelte-query";
  import type { TicketDetail } from "../lib/types";
  import { mutateJsonAndWaitForScreen } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import { machineName, type TicketLocale } from "../lib/ticketMachines";
  import { selfImprovingStaffIsShown } from "../lib/memory/shown";
  import { ticketMenuGroups } from "../lib/pageHeader/logic/ticketMenu";
  import { recheckWorkerCleanup, workerCleanupMessage } from "../lib/workerCleanup";
  import { ticketDeletion } from "./TicketDeletionDialog.svelte";
  import WorkMoveDialog from "./machines/WorkMoveDialog.svelte";
  import PageActionsMenu from "./pageHeader/PageActionsMenu.svelte";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";

  let { ticket, terminal, machineId, locale, cleanupNote = $bindable(null), error = $bindable(null), at = undefined, onclose = undefined, menuState = $bindable(false), lead = [] }: {
    ticket: Pick<TicketDetail, "id" | "manager_id" | "is_backlogged" | "starting_branch" | "machine_name" | "without_memory">;
    terminal: boolean;
    machineId?: string;
    locale?: TicketLocale;
    cleanupNote?: string | null;
    error?: unknown;
    at?: { x: number; y: number } | null;
    onclose?: (returnFocus: boolean) => void;
    menuState?: boolean | MenuPoint;
    lead?: PageMenuEntry[];
  } = $props();
  const askDelete = ticketDeletion();
  const machines = createQuery(() => queries.machines());
  let move = $state<{ openDialog: () => void } | null>(null);
  let busy = $state(false);

  async function act(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    error = null;
    cleanupNote = null;
    try {
      await action();
    } catch (err) {
      cleanupNote = null;
      error = err;
    } finally {
      busy = false;
    }
  }

  const path = () => `/api/tickets/${encodeURIComponent(ticket.id)}`;
  /** The branch saves even while another action runs, so what was typed is never dropped. */
  async function saveStartingBranch(branch: string): Promise<void> {
    error = null;
    try {
      await mutateJsonAndWaitForScreen(path(), { method: "PATCH", body: { starting_branch: branch || null } });
    } catch (err) {
      error = err;
    }
  }
  const groups = $derived(ticketMenuGroups({
    terminal,
    backlogged: Boolean(ticket.is_backlogged),
    busy,
    machineName: machineName(locale, machineId, machines.data?.machines, ticket.machine_name),
    startingBranch: ticket.starting_branch ?? null,
    withoutMemory: $selfImprovingStaffIsShown ? Boolean(ticket.without_memory) : null
  }, {
    setBacklogged: backlogged => void act(() =>
      takeFromReview(`ticket:${ticket.id}`, () => mutateJsonAndWaitForScreen(`${path()}/${backlogged ? "backlog" : "resume"}`, { method: "POST", body: {} }))),
    deleteTicket: () => askDelete(ticket.id, ticket.manager_id ?? null),
    moveMachine: () => move?.openDialog(),
    saveStartingBranch: branch => void saveStartingBranch(branch),
    setWithoutMemory: without_memory => void act(() =>
      mutateJsonAndWaitForScreen(path(), { method: "PATCH", body: { without_memory } })),
    recheckCleanup: () => void act(async () => {
      cleanupNote = "Checking cleanup…";
      cleanupNote = workerCleanupMessage(await recheckWorkerCleanup(ticket.id));
    })
  }));
</script>

<WorkMoveDialog bind:this={move} owner={{ kind: "ticket", id: ticket.id }} currentMachineId={machineId} trigger="status" />
<PageActionsMenu groups={[lead, ...groups]} {at} {onclose} bind:menuState />
